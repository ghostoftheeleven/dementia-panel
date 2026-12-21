package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"syscall"
	"time"

	"github.com/gorilla/websocket"
)

const helperSocket = "/run/velafall-agent-helper.sock"
const maxFrame = 4096
const journalFile = "claims.json"

var (
	jobID         = regexp.MustCompile("^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
	pluginID      = regexp.MustCompile("^[a-z0-9][a-z0-9-]{0,63}$")
	containerName = regexp.MustCompile("^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$")
)

type job struct {
	Type      string `json:"type"`
	ID        string `json:"id"`
	PluginID  string `json:"pluginId"`
	Target    string `json:"target"`
	Action    string `json:"action"`
	ExpiresAt int64  `json:"expiresAt"`
}

func (j job) valid(now time.Time) bool {
	switch j.Action {
	case "status", "start", "stop", "restart":
	default:
		return false
	}
	return j.Type == "job" && jobID.MatchString(j.ID) && pluginID.MatchString(j.PluginID) &&
		containerName.MatchString(j.Target) && j.ExpiresAt >= now.Add(50*time.Second).UnixMilli() &&
		j.ExpiresAt <= now.Add(3*time.Minute).UnixMilli()
}

// Write before contacting the helper. A disconnect or crash after this point
// must never cause a second restart. Retain the claim past the job's lifetime.
func claim(dir string, j job) bool {
	now := time.Now()
	if !j.valid(now) {
		return false
	}
	d, err := os.Open(dir)
	if err != nil {
		return false
	}
	defer d.Close()
	if syscall.Flock(int(d.Fd()), syscall.LOCK_EX|syscall.LOCK_NB) != nil {
		return false
	}
	claims := make(map[string]int64)
	f, err := os.Open(filepath.Join(dir, journalFile))
	if err == nil {
		defer f.Close()
		data, err := io.ReadAll(io.LimitReader(f, 512*1024))
		if err != nil || json.Unmarshal(data, &claims) != nil || claims == nil {
			return false
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return false
	}
	if _, ok := claims[j.ID]; ok {
		return false
	}
	for id, expiry := range claims {
		if expiry < now.UnixMilli() {
			delete(claims, id)
		}
	}
	if len(claims) >= 4096 {
		return false
	}
	claims[j.ID] = j.ExpiresAt + int64(5*time.Minute/time.Millisecond)
	return saveJSON(dir, journalFile, claims) == nil
}

type helperRequest struct {
	PluginID  string `json:"pluginId"`
	Container string `json:"container"`
	Action    string `json:"action"`
}

func executeJob(ctx context.Context, dir, socket string, j job) string {
	if ctx.Err() != nil || !claim(dir, j) {
		return "denied"
	}
	ctx, cancel := context.WithTimeout(ctx, 45*time.Second)
	defer cancel()
	c, err := (&net.Dialer{}).DialContext(ctx, "unix", socket)
	if err != nil {
		return "failed"
	}
	defer c.Close()
	deadline, _ := ctx.Deadline()
	if c.SetDeadline(deadline) != nil || !j.valid(time.Now()) {
		return "denied"
	}
	stop := context.AfterFunc(ctx, func() { c.Close() })
	defer stop()
	if json.NewEncoder(c).Encode(helperRequest{j.PluginID, j.Target, j.Action}) != nil {
		return "unknown"
	}
	line, err := bufio.NewReaderSize(c, maxFrame).ReadSlice('\n')
	var result struct {
		OK    bool   `json:"ok"`
		State string `json:"state"`
		Error string `json:"error"`
	}
	if err != nil || json.Unmarshal(line, &result) != nil {
		return "unknown"
	}
	if result.OK && (result.State == "running" || result.State == "stopped") {
		return result.State
	}
	switch result.Error {
	case "denied":
		return "denied"
	case "failed", "not_found":
		return "failed"
	}
	return "unknown"
}

func readFrame(c *websocket.Conn, dest any) error {
	kind, payload, err := c.ReadMessage()
	if err != nil {
		return err
	}
	decoder := json.NewDecoder(bytes.NewReader(payload))
	decoder.DisallowUnknownFields()
	if kind != websocket.TextMessage || decoder.Decode(dest) != nil || decoder.Decode(new(any)) != io.EOF {
		return errors.New("invalid agent frame")
	}
	return nil
}

type approvedService struct {
	PluginID  string `json:"pluginId"`
	Container string `json:"container"`
}

// Only forward validated descriptors. Never send local IDs, config paths or error details.
func listServices(ctx context.Context, socket string) ([]approvedService, error) {
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	c, err := (&net.Dialer{}).DialContext(ctx, "unix", socket)
	if err != nil {
		return nil, err
	}
	defer c.Close()
	deadline, _ := ctx.Deadline()
	if err := c.SetDeadline(deadline); err != nil {
		return nil, err
	}
	stop := context.AfterFunc(ctx, func() { c.Close() })
	defer stop()
	if err := json.NewEncoder(c).Encode(map[string]string{"action": "list"}); err != nil {
		return nil, err
	}
	line, err := bufio.NewReaderSize(c, 16384).ReadSlice('\n')
	if err != nil {
		return nil, err
	}
	var reply struct {
		OK       bool              `json:"ok"`
		Services []approvedService `json:"services"`
	}
	if json.Unmarshal(line, &reply) != nil || !reply.OK || len(reply.Services) > 48 {
		return nil, errors.New("invalid helper inventory")
	}
	for _, s := range reply.Services {
		if !pluginID.MatchString(s.PluginID) || !containerName.MatchString(s.Container) {
			return nil, errors.New("invalid service")
		}
	}
	slices.SortFunc(reply.Services, func(a, b approvedService) int {
		if a.PluginID == b.PluginID {
			return strings.Compare(a.Container, b.Container)
		}
		return strings.Compare(a.PluginID, b.PluginID)
	})
	return slices.Compact(reply.Services), nil
}

func stream(ctx context.Context, dial *websocket.Dialer, s state, dir, socket string, managed bool) {
	if !validOrigin(s.Panel) {
		return
	}
	auth := map[string]any{"type": "auth", "token": s.Secret, "managed": managed}
	var announced []approvedService
	if managed {
		announced, _ = listServices(ctx, socket)
		if len(announced) > 0 {
			auth["services"] = announced
		}
	}
	c, response, err := dial.DialContext(ctx, "wss://"+strings.TrimPrefix(s.Panel, "https://")+"/api/agent/ws", nil)
	if err != nil {
		if response != nil {
			response.Body.Close()
		}
		return
	}
	defer c.Close()
	closeOnStop := context.AfterFunc(ctx, func() { c.Close() })
	defer closeOnStop()
	c.SetReadLimit(maxFrame)
	c.SetReadDeadline(time.Now().Add(10 * time.Second))
	c.SetWriteDeadline(time.Now().Add(5 * time.Second))
	if c.WriteJSON(auth) != nil {
		return
	}
	var ready struct {
		Type   string `json:"type"`
		HostID int64  `json:"hostId"`
	}
	if readFrame(c, &ready) != nil || ready.Type != "ready" || ready.HostID != s.ID {
		return
	}
	ping := c.PingHandler()
	c.SetPingHandler(func(data string) error {
		c.SetReadDeadline(time.Now().Add(65 * time.Second))
		return ping(data)
	})
	// Continue reading ping frames while the sole worker waits for the helper.
	jobs, cancel := context.WithCancel(ctx)
	// Detect approval changes separately so a slow local read never blocks a job.
	// Reconnect only from the idle worker after any outstanding result was sent.
	changed := make(chan struct{})
	go func() {
		ticker := time.NewTicker(15 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-jobs.Done():
				return
			case <-ticker.C:
				if managed != helperInstalled() {
					close(changed)
					return
				}
				if managed {
					next, err := listServices(jobs, socket)
					if err == nil && !slices.Equal(announced, next) {
						close(changed)
						return
					}
				}
			}
		}
	}()
	requests := make(chan job)
	done := make(chan struct{})
	defer func() { cancel(); c.Close(); <-done }()
	go func() {
		defer close(done)
		for {
			select {
			case <-jobs.Done():
				return
			case <-changed:
				c.Close()
				return
			case j := <-requests:
				result := executeJob(jobs, dir, socket, j)
				c.SetWriteDeadline(time.Now().Add(5 * time.Second))
				if c.WriteJSON(map[string]string{"type": "result", "id": j.ID, "result": result}) != nil {
					c.Close()
					return
				}
			}
		}
	}()
	for {
		c.SetReadDeadline(time.Now().Add(65 * time.Second))
		var j job
		if readFrame(c, &j) != nil || !managed || j.Type != "job" || !jobID.MatchString(j.ID) {
			return
		}
		select {
		case requests <- j:
		case <-jobs.Done():
			return
		case <-time.After(time.Second):
			return // concurrent dispatch violates the serial queue protocol
		}
	}
}

func helperInstalled() bool {
	info, err := os.Lstat(helperSocket)
	return err == nil && info.Mode()&os.ModeSocket != 0 && info.Sys().(*syscall.Stat_t).Uid == 0
}

func runStream(ctx context.Context, s state, dir string) {
	dial := websocket.Dialer{HandshakeTimeout: 10 * time.Second}
	delay := time.Second
	for ctx.Err() == nil {
		started := time.Now()
		managed := helperInstalled()
		stream(ctx, &dial, s, dir, helperSocket, managed)
		if time.Since(started) >= 15*time.Second || managed != helperInstalled() {
			delay = time.Second
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(delay):
		}
		delay = min(delay*2, 30*time.Second)
	}
}
