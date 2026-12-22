package helper

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"

	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"syscall"
	"time"
)

// Provisioning uses a separate socket-activated process. Local root must
// grant permission once or install each worker manually. No URL, script, command or environment comes over WSS.
const TaskSocket = "/run/velafall-agent-tasks.sock"
const workerDir = "/etc/velafall-agent-workers"
const MaxFrame = 8 << 20
const taskUnit = "velafall-agent-tasks.socket"
const lockFile = "/run/velafall-agent-install.lock"

var official = []string{"amneziawg", "vless-reality", "rustdesk", "adguard-home", "stalwart-mail", "privatebin", "librespeed", "midnight-protocol", "caddy-manager", "sirena"}
var revision = regexp.MustCompile("^[0-9a-f]{40}$")

type Task struct {
	WorkerSHA256 string          `json:"workerSha256,omitempty"`
	Type         string          `json:"type"`
	ID           string          `json:"id"`
	PluginID     string          `json:"pluginId"`
	Operation    string          `json:"operation"`
	Payload      json.RawMessage `json:"payload"`
	ExpiresAt    int64           `json:"expiresAt"`
}
type Result struct {
	Type   string `json:"type"`
	ID     string `json:"id"`
	Code   int    `json:"code"`
	Stdout string `json:"stdout"`
	Stderr string `json:"stderr"`
}

func (t Task) Result(code int) Result {
	return Result{Type: "pluginResult", ID: t.ID, Code: code}
}

func supported(id string) bool {
	for _, name := range official {
		if name == id {
			return true
		}
	}
	return false
}

func (t Task) Valid(now time.Time) bool {
	vpn := t.PluginID == "amneziawg" || t.PluginID == "vless-reality"
	if !vpn && !fullID.MatchString(t.WorkerSHA256) {
		return false
	}
	switch t.Operation {
	case "inspect", "install", "apply":
	case "sync", "poll":
		if !vpn {
			return false
		}
	case "update":
		if !fullID.MatchString(t.WorkerSHA256) {
			return false
		}
	case "remove":
		if vpn {
			return false
		}
	default:
		return false
	}
	return t.Type == "pluginTask" && supported(t.PluginID) && len(t.Payload) > 0 && t.Payload[0] == '{' && len(t.Payload) < MaxFrame &&
		t.ExpiresAt >= now.Add(10*time.Second).UnixMilli() && t.ExpiresAt <= now.Add(22*time.Minute).UnixMilli()
}

func trusted(path string, dir bool) bool {
	info, err := os.Lstat(path)
	if err != nil || info.Sys().(*syscall.Stat_t).Uid != 0 {
		return false
	}
	if dir {
		return info.IsDir() && info.Mode().Perm() == 0711
	}
	return info.Mode().IsRegular() && info.Mode().Perm() == 0600
}

func workerFile(id string) string { return filepath.Join(workerDir, id+".sh") }

func EnabledPlugins() []string {
	var ids []string
	if trusted(workerDir, true) {
		auto := AutomaticPlugins()
		for _, id := range official {
			if auto && automaticAllowed(id) || !auto && trusted(workerFile(id), false) {
				ids = append(ids, id)
			}
		}
	}
	return ids
}

func lock() (*os.File, error) {
	f, err := os.OpenFile(lockFile, os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return nil, err
	}
	if err = syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		f.Close()
		return nil, errors.New("уже выполняется задание или обновление")
	}
	return f, nil
}

func verifyWorker(reader io.Reader, digest string) ([]byte, error) {
	const limit = 2 << 20
	body, err := io.ReadAll(io.LimitReader(reader, limit+1))
	if err != nil || len(body) == 0 || len(body) > limit || fmt.Sprintf("%x", sha256.Sum256(body)) != digest {
		return nil, errors.New("неверный файл или SHA-256 обработчика")
	}
	return body, nil
}

func configureWorker(args []string) error {
	if len(args) < 2 || !supported(args[1]) {
		return errors.New("неизвестный плагин")
	}
	id := args[1]
	disable := args[0] == "disable-plugin"
	if disable && len(args) != 2 || !disable && (len(args) != 4 || !fullID.MatchString(args[2]) || !revision.MatchString(args[3])) {
		return errors.New("enable-plugin ID SHA256 COMMIT или disable-plugin ID")
	}
	guard, err := lock()
	if err != nil {
		return err
	}
	defer guard.Close()
	path := workerFile(id)
	if disable {
		if !trusted(workerDir, true) {
			return errors.New("проверьте права каталога обработчиков")
		}
		if AutomaticPlugins() {
			if err = os.WriteFile(denyFile(id), nil, 0600); err != nil {
				return err
			}
		}
		if err = os.Remove(path); err != nil && !os.IsNotExist(err) {
			return err
		}
		if len(EnabledPlugins()) == 0 {
			_, err = systemctl(context.Background(), "disable", "--now", taskUnit)
		}
		return err
	}
	if _, err = exec.LookPath("/usr/bin/python3"); err != nil {
		return errors.New("требуется python3")
	}
	if _, err = os.Lstat(workerDir); os.IsNotExist(err) {
		if err = os.Mkdir(workerDir, 0700); err != nil {
			return err
		}
		if err = os.Chmod(workerDir, 0711); err != nil {
			return err
		}
	}
	if !trusted(workerDir, true) {
		return errors.New("проверьте права каталога обработчиков")
	}
	reader, err := officialFile(context.Background(), args[3]+"/plugins/"+id+"/worker.sh")
	if err != nil {
		return err
	}
	defer reader.Close()
	body, err := verifyWorker(reader, args[2])
	if err != nil {
		return err
	}
	if _, err = systemctl(context.Background(), "enable", "--now", taskUnit); err != nil {
		return fmt.Errorf("запуск %s: %w", taskUnit, err)
	}
	if err = saveWorker(path, body); err != nil {
		return err
	}
	if err = os.Remove(denyFile(id)); err != nil && !os.IsNotExist(err) {
		return err
	}
	return nil
}

func saveWorker(path string, body []byte) error {
	f, err := os.CreateTemp(workerDir, ".worker-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	if _, err = f.Write(body); err == nil {
		err = f.Sync()
	}
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	return os.Rename(f.Name(), path)
}

type limitedOutput struct {
	buf      bytes.Buffer
	overflow bool
}

func (out *limitedOutput) Write(p []byte) (int, error) {
	const size = 3 << 20
	if out.buf.Len()+len(p) > size {
		out.overflow = true
		return len(p), nil
	}
	return out.buf.Write(p)
}

func executeWorker(ctx context.Context, t Task, path string) Result {
	if !t.Valid(time.Now()) {
		return t.Result(125)
	}
	// Keep the worker's stdin separate from its immutable code and arguments.
	ctx, cancel := context.WithTimeout(ctx, 20*time.Minute)
	defer cancel()
	cmd := exec.CommandContext(ctx, "/bin/bash", path, t.Operation)
	cmd.Stdin = bytes.NewReader(t.Payload)
	cmd.Env = []string{"PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin", "LANG=C.UTF-8", "HOME=/root", "PANEL_IP="}
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error { return syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL) }
	cmd.WaitDelay = 2 * time.Second
	var stdout, stderr limitedOutput
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	err := cmd.Run()
	if cmd.ProcessState == nil {
		return t.Result(125)
	}
	if ctx.Err() != nil || stdout.overflow || stderr.overflow || cmd.ProcessState.ExitCode() < 0 || errors.Is(err, exec.ErrWaitDelay) {
		return t.Result(124)
	}
	r := t.Result(cmd.ProcessState.ExitCode())
	r.Stdout = stdout.buf.String()
	r.Stderr = stderr.buf.String()
	if data, _ := json.Marshal(r); len(data) >= MaxFrame {
		return t.Result(124)
	}
	return r
}

func serveTask(reader io.Reader) Result {
	var t Task
	data, err := bufio.NewReaderSize(reader, MaxFrame).ReadSlice('\n')
	if err != nil || json.Unmarshal(data, &t) != nil || !t.Valid(time.Now()) {
		return t.Result(125)
	}
	guard, err := lock()
	if err != nil {
		return t.Result(125)
	}
	defer guard.Close()
	ctx, cancel := context.WithDeadline(context.Background(), time.UnixMilli(t.ExpiresAt).Add(-5*time.Second))
	defer cancel()
	if AutomaticPlugins() {
		if err := ensureAutomatic(ctx, t); err != nil {
			return t.Result(125)
		}
	}
	path := workerFile(t.PluginID)
	if !trusted(workerDir, true) || !trusted(path, false) {
		return t.Result(125)
	}
	if t.WorkerSHA256 != "" {
		data, err := os.ReadFile(path)
		if err != nil || fmt.Sprintf("%x", sha256.Sum256(data)) != t.WorkerSHA256 {
			return t.Result(125)
		}
	}
	return executeWorker(ctx, t, path)
}
