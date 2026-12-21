// Package helper implements a deliberately narrow local service. Only a local
// administrator can approve an existing Docker object, pinned by full ID.
package helper

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"os/user"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const socketPath = "/run/velafall-agent-helper.sock"
const configPath = "/etc/velafall-agent.d"

var pluginName = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,63}$`)
var containerName = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$`)
var fullID = regexp.MustCompile(`^[a-f0-9]{64}$`)

type request struct {
	Plugin    string `json:"pluginId"`
	Container string `json:"container"`
	Action    string `json:"action"`
}
type service struct {
	Plugin    string `json:"pluginId"`
	Container string `json:"container"`
}
type reply struct {
	Services []service `json:"services,omitempty"`
	OK       bool      `json:"ok"`
	State    string    `json:"state,omitempty"`
	Error    string    `json:"error,omitempty"`
}
type docker struct {
	client *http.Client
	dir    string
}
type info struct {
	ID    string `json:"Id"`
	Name  string
	State struct {
		Running    bool
		Paused     bool
		Restarting bool
		Dead       bool
	}
}

func (d docker) call(ctx context.Context, method, endpoint string, out *info) error {
	req, err := http.NewRequestWithContext(ctx, method, "http://docker/containers/"+endpoint, nil)
	if err != nil {
		return err
	}
	res, err := d.client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode == 404 {
		return os.ErrNotExist
	}
	if method == http.MethodPost && (res.StatusCode == 204 || res.StatusCode == 304) {
		return nil
	}
	if res.StatusCode != 200 || out == nil {
		return errors.New("docker rejected request")
	}
	return json.NewDecoder(io.LimitReader(res.Body, 4<<20)).Decode(out)
}
func (d docker) inspect(ctx context.Context, name string) (info, error) {
	var item info
	err := d.call(ctx, http.MethodGet, name+"/json", &item)
	if err != nil {
		return item, err
	}
	if !fullID.MatchString(item.ID) || item.Name != "/"+name {
		return item, errors.New("container identity mismatch")
	}
	return item, nil
}
func (d docker) file(r request) (string, error) {
	if !pluginName.MatchString(r.Plugin) || !containerName.MatchString(r.Container) {
		return "", errors.New("invalid plugin or container")
	}
	return filepath.Join(d.dir, r.Plugin+"@"+r.Container), nil
}
func (d docker) approve(ctx context.Context, r request) error {
	file, err := d.file(r)
	if err != nil {
		return err
	}
	if r.Action == "revoke" {
		return os.Remove(file)
	}
	if r.Action != "allow" {
		return errors.New("expected allow or revoke")
	}
	var item info
	if strings.HasSuffix(r.Container, ".service") {
		item.ID, err = unitFingerprint(ctx, r)
	} else {
		item, err = d.inspect(ctx, r.Container)
	}
	if err != nil {
		return err
	}
	if err = os.MkdirAll(d.dir, 0700); err != nil {
		return err
	}
	f, err := os.CreateTemp(d.dir, ".approval-")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, err = f.WriteString(item.ID)
	closeErr := f.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	return os.Rename(f.Name(), file)
}
func (d docker) handle(ctx context.Context, r request) reply {
	if r.Action == "list" && r.Plugin == "" && r.Container == "" {
		files, err := os.ReadDir(d.dir)
		if err != nil {
			return reply{Error: "failed"}
		}
		result := reply{OK: true}
		for _, entry := range files {
			id, name, ok := strings.Cut(entry.Name(), "@")
			if ok && entry.Type().IsRegular() && pluginName.MatchString(id) && containerName.MatchString(name) {
				result.Services = append(result.Services, service{id, name})
				if len(result.Services) >= 48 {
					break
				}
			}
		}
		return result
	}
	denied := reply{Error: "denied"}
	failed := reply{Error: "failed"}
	file, err := d.file(r)
	if err != nil {
		return denied
	}
	switch r.Action {
	case "start", "stop", "restart", "status":
	default:
		return denied
	}
	allowed, err := os.ReadFile(file)
	if err != nil || !fullID.Match(allowed) {
		return denied
	}
	if strings.HasSuffix(r.Container, ".service") {
		return handleUnit(ctx, r, string(allowed))
	}
	item, err := d.inspect(ctx, r.Container)
	if errors.Is(err, os.ErrNotExist) {
		return reply{Error: "not_found"}
	}
	if err != nil {
		return failed
	}
	if item.ID != string(allowed) {
		return denied
	}
	if r.Action != "status" {
		endpoint := item.ID + "/" + r.Action
		if r.Action != "start" {
			endpoint += "?t=10"
		}
		if err = d.call(ctx, http.MethodPost, endpoint, nil); err != nil {
			return failed
		}
		item, err = d.inspect(ctx, r.Container)
		if err != nil || item.ID != string(allowed) {
			return failed
		}
	}
	if item.State.Dead || item.State.Restarting || item.State.Paused {
		return failed
	}
	if item.State.Running {
		return reply{OK: true, State: "running"}
	}
	return reply{OK: true, State: "stopped"}
}

func (d docker) serve(c net.Conn) {
	defer c.Close()
	c.SetDeadline(time.Now().Add(42 * time.Second))
	ctx, cancel := context.WithTimeout(context.Background(), 40*time.Second)
	defer cancel()
	var r request
	line, err := bufio.NewReaderSize(c, 4096).ReadSlice('\n')
	result := reply{Error: "denied"}
	if err == nil && json.Unmarshal(line, &r) == nil {
		result = d.handle(ctx, r)
	}
	_ = json.NewEncoder(c).Encode(result)
}
func Main(args []string) {
	if os.Geteuid() != 0 {
		log.Fatal("Требуются права администратора")
	}
	if len(args) == 1 && args[0] == "serve-task" {
		json.NewEncoder(os.Stdout).Encode(serveTask(os.Stdin))
		return
	}
	if len(args) > 0 && (args[0] == "enable-plugin" || args[0] == "disable-plugin") {
		if err := configureWorker(args); err != nil {
			log.Fatal(err)
		}
		fmt.Println("Готово")
		return
	}
	d := docker{dir: configPath, client: &http.Client{Transport: &http.Transport{
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			return (&net.Dialer{}).DialContext(ctx, "unix", "/var/run/docker.sock")
		},
	}, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}
	if len(args) == 3 {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if err := d.approve(ctx, request{Plugin: args[1], Container: args[2], Action: args[0]}); err != nil {
			log.Fatal(err)
		}
		fmt.Println("Готово")
		return
	}
	if len(args) != 1 || args[0] != "serve" {
		log.Fatal("velafall-agent-helper allow|revoke PLUGIN CONTAINER")
	}
	group, err := user.LookupGroup("velafall-agent")
	if err != nil {
		log.Fatal(err)
	}
	gid, err := strconv.Atoi(group.Gid)
	if err != nil || gid <= 0 {
		log.Fatal("invalid group")
	}
	if fi, err := os.Lstat(socketPath); err == nil && fi.Mode()&os.ModeSocket != 0 {
		if err = os.Remove(socketPath); err != nil {
			log.Fatal(err)
		}
	}
	l, err := net.Listen("unix", socketPath)
	if err != nil {
		log.Fatal(err)
	}
	defer l.Close()
	if err = os.Chown(socketPath, 0, gid); err != nil {
		log.Fatal(err)
	}
	if err = os.Chmod(socketPath, 0660); err != nil {
		log.Fatal(err)
	}
	for {
		c, err := l.Accept()
		if err != nil {
			log.Fatal(err)
		}
		d.serve(c)
	}
}
