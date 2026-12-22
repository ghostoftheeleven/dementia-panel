package helper

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func sampleTask() Task {
	return Task{Type: "pluginTask", ID: "01a69571-514b-4d16-add2-ac387fcbff99", PluginID: "amneziawg", Operation: "sync", Payload: json.RawMessage(`{"config":"$(false)"}`), ExpiresAt: time.Now().Add(21 * time.Minute).UnixMilli()}
}

func TestWorkerPolicy(t *testing.T) {
	for _, op := range []string{"inspect", "install", "apply", "sync", "poll"} {
		req := sampleTask()
		req.Operation = op
		if !req.Valid(time.Now()) {
			t.Fatal(op)
		}
	}
	for _, change := range []func(*Task){
		func(req *Task) { req.Type = "job" },
		func(req *Task) { req.PluginID = "../amneziawg" },
		func(req *Task) { req.PluginID = "other" },
		func(req *Task) { req.Operation = "bash" },
		func(req *Task) { req.Payload = json.RawMessage("[]") },
		func(req *Task) { req.ExpiresAt = 0 },
		func(req *Task) { req.ExpiresAt = time.Now().Add(time.Hour).UnixMilli() },
	} {
		req := sampleTask()
		change(&req)
		if req.Valid(time.Now()) {
			t.Fatal(req)
		}
	}
	for _, args := range [][]string{{"enable-plugin", "amneziawg"}, {"disable-plugin", "../other"}, {"enable-plugin", "amneziawg", strings.Repeat("a", 64), "main"}} {
		if configureWorker(args) == nil {
			t.Fatal(args)
		}
	}
	body := "echo test"
	digest := fmt.Sprintf("%x", sha256.Sum256([]byte(body)))
	if _, err := verifyWorker(strings.NewReader(body), digest); err != nil {
		t.Fatal(err)
	}
	if _, err := verifyWorker(strings.NewReader(body+"-changed"), digest); err == nil {
		t.Fatal("unverified worker")
	}
}

func TestRunWorker(t *testing.T) {
	path := filepath.Join(t.TempDir(), "worker.sh")
	run := func(code string, timeout time.Duration) Result {
		if err := os.WriteFile(path, []byte(code), 0600); err != nil {
			t.Fatal(err)
		}
		if err := os.Chmod(path, 0600); err != nil {
			t.Fatal(err)
		}
		ctx, cancel := context.WithTimeout(context.Background(), timeout)
		defer cancel()
		return executeWorker(ctx, sampleTask(), path)
	}
	t.Setenv("UNSAFE", "secret")
	r := run(`echo "$1$UNSAFE"; cat; echo "message" >&2; exit 7`, time.Second)
	if r.Code != 7 || r.Stdout != "sync\n"+string(sampleTask().Payload) || r.Stderr != "message\n" {
		t.Fatal(r)
	}
	if r = run("sleep 60", 150*time.Millisecond); r.Code != 124 {
		t.Fatal(r.Code)
	}
	if r = run("head -c 4000000 /dev/zero", 3*time.Second); r.Code != 124 || r.Stdout != "" {
		t.Fatal(r.Code)
	}
}

func TestServiceTaskPolicy(t *testing.T) {
	for _, plugin := range []string{"privatebin", "librespeed", "adguard-home", "rustdesk", "stalwart-mail", "sirena", "midnight-protocol", "caddy-manager"} {
		req := sampleTask()
		req.PluginID = plugin
		req.Operation = "install"
		if req.Valid(time.Now()) {
			t.Fatal("missing worker pin", plugin)
		}
		req.WorkerSHA256 = strings.Repeat("a", 64)
		for _, op := range []string{"install", "inspect", "apply", "update", "remove"} {
			req.Operation = op
			if !req.Valid(time.Now()) {
				t.Fatal(plugin, op)
			}
		}
		for _, op := range []string{"sync", "poll", "exec"} {
			req.Operation = op
			if req.Valid(time.Now()) {
				t.Fatal(plugin, op)
			}
		}
	}
}
