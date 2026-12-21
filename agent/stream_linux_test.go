package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

func testJob() job {
	return job{"job", "01a69571-514b-4d16-add2-ac387fcbff99", "vless-reality", "dementia-xray", "restart", time.Now().Add(2 * time.Minute).UnixMilli()}
}

func TestStreamRoundTrip(t *testing.T) {
	dir := t.TempDir()
	socket := filepath.Join(dir, "helper.sock")
	ln, err := net.Listen("unix", socket)
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	var hits atomic.Int32
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			c.SetDeadline(time.Now().Add(5 * time.Second))
			var req map[string]string
			if json.NewDecoder(c).Decode(&req) == nil && req["action"] == "list" && len(req) == 1 {
				fmt.Fprintln(c, `{"ok":true,"services":[{"pluginId":"vless-reality","container":"dementia-xray","secret":"not for the panel"}]}`)
				c.Close()
				continue
			}
			hits.Add(1)
			if len(req) != 3 || req["action"] != "restart" || req["container"] != "dementia-xray" || req["pluginId"] != "vless-reality" {
				t.Error("unsafe helper protocol")
			}
			fmt.Fprintln(c, `{"ok":true,"state":"running","details":"not for the panel"}`)
			c.Close()
		}
	}()
	const token = "secret"
	j := testJob()
	checked := make(chan bool, 2)
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ok := false
		defer func() { checked <- ok }()
		if r.URL.RequestURI() != "/api/agent/ws" || r.Header.Get("Authorization") != "" {
			return
		}
		upgrader := websocket.Upgrader{}
		c, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer c.Close()
		c.SetReadDeadline(time.Now().Add(4 * time.Second))
		var auth map[string]any
		if c.ReadJSON(&auth) != nil || auth["type"] != "auth" || auth["token"] != token || auth["managed"] != true {
			return
		}
		services, _ := json.Marshal(auth["services"])
		if string(services) != `[{"container":"dementia-xray","pluginId":"vless-reality"}]` {
			return
		}
		c.WriteJSON(map[string]any{"type": "ready", "hostId": 4})
		c.WriteControl(websocket.PingMessage, nil, time.Now().Add(time.Second))
		pong := false
		c.SetPongHandler(func(string) error { pong = true; return nil })
		for i := 0; i < 2; i++ {
			want := "denied"
			if i == 0 && hits.Load() == 0 {
				want = "running"
			}
			c.WriteJSON(j)
			var reply map[string]string
			if c.ReadJSON(&reply) != nil || len(reply) != 3 || reply["id"] != j.ID || reply["type"] != "result" || reply["result"] != want || !pong {
				return
			}
		}
		ok = true
	}))
	defer srv.Close()
	for i := 0; i < 2; i++ {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		stream(ctx, &websocket.Dialer{TLSClientConfig: srv.Client().Transport.(*http.Transport).TLSClientConfig}, state{srv.URL, token, 4}, dir, socket, true)
		select {
		case ok := <-checked:
			if !ok {
				t.Error("wrong wire payload")
			}
		case <-ctx.Done():
			t.Error("timeout")
		}
		cancel()
	}
	if hits.Load() != 1 {
		t.Fatalf("executed %d times", hits.Load())
	}
}

func TestStreamRejectsUntrustedTargets(t *testing.T) {
	for _, change := range []func(*job){
		func(j *job) { j.ID = "../../state" },
		func(j *job) { j.Action = "exec" },
		func(j *job) { j.Action = "" },
		func(j *job) { j.Target = "/bin/bash" },
		func(j *job) { j.PluginID = "invalid name" },
		func(j *job) { j.ExpiresAt = time.Now().Add(30 * time.Second).UnixMilli() },
		func(j *job) { j.ExpiresAt = time.Now().Add(time.Hour).UnixMilli() },
	} {
		j := testJob()
		change(&j)
		if claim(t.TempDir(), j) {
			t.Errorf("accepted invalid job: %+v", j)
		}
	}
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, journalFile), []byte("truncated"), 0600); err != nil {
		t.Fatal(err)
	}
	if claim(dir, testJob()) {
		t.Fatal("ignored corrupt claim file")
	}
}

func TestStreamAuthBoundary(t *testing.T) {
	for _, mode := range []string{"monitor", "host-mismatch", "redirect", "extra-fields"} {
		t.Run(mode, func(t *testing.T) {
			dir := t.TempDir()
			var requests atomic.Int32
			srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				requests.Add(1)
				if mode == "redirect" {
					http.Redirect(w, r, "/other", 307)
					return
				}
				upgrader := websocket.Upgrader{}
				c, err := upgrader.Upgrade(w, r, nil)
				if err != nil {
					return
				}
				defer c.Close()
				c.SetReadDeadline(time.Now().Add(2 * time.Second))
				var auth map[string]any
				if c.ReadJSON(&auth) != nil || auth["managed"] != (mode != "monitor") {
					t.Error("unexpected capability")
					return
				}
				id := 4
				if mode == "host-mismatch" {
					id = 5
				}
				c.WriteJSON(map[string]any{"type": "ready", "hostId": id})
				frame, _ := json.Marshal(testJob())
				if mode == "extra-fields" {
					frame = []byte(strings.TrimSuffix(string(frame), "}") + `,"script":"bad"}`)
				}
				c.WriteMessage(websocket.TextMessage, frame)
				if _, _, err = c.ReadMessage(); err == nil {
					t.Error("processed invalid request")
				}
			}))
			defer srv.Close()
			ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
			defer cancel()
			stream(ctx, &websocket.Dialer{TLSClientConfig: srv.Client().Transport.(*http.Transport).TLSClientConfig}, state{srv.URL, "secret", 4}, dir, "", mode != "monitor")
			if requests.Load() != 1 {
				t.Error("unexpected request count")
			}
			if _, err := os.Stat(filepath.Join(dir, journalFile)); !os.IsNotExist(err) {
				t.Error("invalid claim")
			}
		})
	}
}
