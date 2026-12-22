package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
)

func TestRegistrationAndHeartbeat(t *testing.T) {
	dir := t.TempDir()
	ctx := context.Background()
	token := strings.Repeat("b", 64)
	var attempts atomic.Int32
	var beat atomic.Int32
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		s, err := load(dir)
		if err != nil || r.Method != "POST" || r.Header.Get("Content-Type") != "application/json" {
			t.Errorf("expected persisted state and POST: %v", err)
			w.WriteHeader(400)
			return
		}
		switch r.URL.Path {
		case "/api/agent/enroll":
			var payload map[string]string
			if json.NewDecoder(r.Body).Decode(&payload) != nil || payload["token"] != token || payload["secret"] != s.Secret || payload["hostname"] == "" || s.ID != 0 || r.Header.Get("Authorization") != "" {
				t.Error("wrong enrollment")
			}
			if attempts.Add(1) == 1 {
				w.WriteHeader(503)
				fmt.Fprint(w, token)
				return
			}
			fmt.Fprint(w, `{"id":42}`)
		case "/api/agent/heartbeat":
			var m metrics
			if json.NewDecoder(r.Body).Decode(&m) != nil || r.Header.Get("Authorization") != "Bearer "+s.Secret || s.ID != 42 || m.MemoryTotalBytes == 0 || m.MemoryTotalBytes < m.MemoryAvailableBytes || m.DiskTotalBytes == 0 || m.DiskTotalBytes < m.DiskFreeBytes || m.Hostname == "" || m.Arch == "" || m.Version != version {
				t.Error("wrong heartbeat")
			}
			if (runtime.GOOS == "windows") != (m.Platform == "windows" && m.Load1 == nil) {
				t.Error("wrong platform metrics")
			}
			if beat.Add(1) == 1 {
				if m.AppliedRevision != 0 || m.AppliedIntervalSeconds != 20 {
					t.Error("unexpected initial revision")
				}
				fmt.Fprint(w, `{"ok":true,"desired":{"revision":3,"intervalSeconds":60}}`)
			} else {
				if m.AppliedRevision != 3 || m.AppliedIntervalSeconds != 60 {
					t.Error("agent did not report applied revision")
				}
				fmt.Fprint(w, `{"ok":true}`)
			}
		default:
			t.Error("wrong path")
			w.WriteHeader(400)
		}
	}))
	defer server.Close()
	c := client(server.Client().Transport)
	err := enroll(ctx, c, dir, server.URL, token)
	if err == nil || strings.Contains(err.Error(), token) {
		t.Fatal("must not log server body")
	}
	pending, err := load(dir)
	if err != nil || pending.ID != 0 {
		t.Fatal("expected pending registration")
	}
	if err = enroll(ctx, c, dir, "https://other.invalid", token); err == nil {
		t.Fatal("panel switch allowed")
	}
	if err = enroll(ctx, c, dir, server.URL, token); err != nil {
		t.Fatal(err)
	}
	s, err := load(dir)
	if err != nil || pending.Secret != s.Secret || s.ID != 42 {
		t.Fatal("key lost")
	}
	file := filepath.Join(dir, "agent.json")
	data, err := os.ReadFile(file)
	if err != nil || strings.Contains(string(data), token) {
		t.Fatal("invitation stored")
	}
	info, err := os.Stat(file)
	if err != nil || (runtime.GOOS != "windows" && info.Mode().Perm() != 0600) {
		t.Fatal("unsafe permissions")
	}
	if err = enroll(ctx, c, dir, server.URL, token); err == nil || attempts.Load() != 2 {
		t.Fatal("duplicate enrollment")
	}
	current := schedule{IntervalSeconds: 20}
	for i := 0; i < 2; i++ {
		if err = heartbeat(ctx, c, s, &current); err != nil {
			t.Fatal(err)
		}
		if current.Revision != 3 || current.IntervalSeconds != 60 {
			t.Fatal("desired interval not applied or not retained")
		}
	}
}

func TestRefuseRedirectAndInvalidOrigins(t *testing.T) {
	for _, raw := range []string{"http://example.org", "https://user@example.org", "https://example.org?x", "https://example.org#x", "https://example.org/path", "https://:443"} {
		if validOrigin(raw) {
			t.Errorf("accepted %q", raw)
		}
	}
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/agent/enroll" {
			t.Error("followed redirect")
		}
		http.Redirect(w, r, "/other", 307)
	}))
	defer server.Close()
	if err := enroll(context.Background(), client(server.Client().Transport), t.TempDir(), server.URL, strings.Repeat("b", 64)); err == nil {
		t.Fatal("redirect accepted")
	}
}

func TestScheduleValidation(t *testing.T) {
	current := schedule{IntervalSeconds: 20}
	for _, next := range []schedule{{Sirena: false, Revision: -1, IntervalSeconds: 10}, {Sirena: false, Revision: 2, IntervalSeconds: 0}, {Sirena: false, Revision: 3, IntervalSeconds: 5}, {Sirena: false, Revision: 4, IntervalSeconds: 100}, {Sirena: false, Revision: 1 << 53, IntervalSeconds: 60}} {
		current.apply(next)
		if current.Revision != 0 || current.IntervalSeconds != 20 {
			t.Error("invalid schedule applied")
		}
	}
	for _, desired := range []schedule{{Sirena: false, Revision: 1, IntervalSeconds: 10}, {Sirena: true, Revision: 2, IntervalSeconds: 60}, {Sirena: false, Revision: 2, IntervalSeconds: 20}, {Sirena: false, Revision: 1, IntervalSeconds: 60}} {
		current.apply(desired)
		if current != desired {
			t.Error("valid revision rejected after change or rollback")
		}
	}
}

func TestExclusiveRegistration(t *testing.T) {
	dir := t.TempDir()
	lock, err := lockRegistration(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer lock.Close()
	if other, err := lockRegistration(dir); err == nil {
		other.Close()
		t.Fatal("concurrent registration was allowed")
	}
}

func TestPowerShellToken(t *testing.T) {
	token := strings.Repeat("b", 64)
	for _, line := range []string{token, "\ufeff" + token, "\ufeff " + token + "\r"} {
		if readToken(line) != token {
			t.Fatal("unexpected invitation bytes")
		}
	}
}
