package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"golang.org/x/sys/windows/svc"
)

func TestWindowsServiceReportsMetricsAndStops(t *testing.T) {
	received := make(chan struct{}, 1)
	panel := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var payload map[string]any
		if r.URL.Path != "/api/agent/heartbeat" || r.Header.Get("Authorization") != "Bearer test" || json.NewDecoder(r.Body).Decode(&payload) != nil {
			t.Error("unexpected request")
		}
		if load, ok := payload["load1"]; !ok || load != nil || payload["platform"] != "windows" {
			t.Errorf("wrong metrics: %v", payload)
		}
		fmt.Fprint(w, `{"ok":true}`)
		received <- struct{}{}
	}))
	defer panel.Close()
	handler := service{client(panel.Client().Transport), state{Panel: panel.URL, Secret: "test", ID: 42}}
	requests := make(chan svc.ChangeRequest, 1)
	defer close(requests)
	statuses := make(chan svc.Status, 4)
	done := make(chan struct{})
	go func() { defer close(done); handler.Execute(nil, requests, statuses) }()
	timeout := time.After(10 * time.Second)
	check := func(expected svc.State) {
		t.Helper()
		select {
		case status := <-statuses:
			if status.State != expected {
				t.Fatalf("expected %d, received %v", expected, status)
			}
		case <-timeout:
			t.Fatalf("service did not reach %d", expected)
		}
	}
	check(svc.StartPending)
	check(svc.Running)
	select {
	case <-received:
	case <-timeout:
		t.Fatal("no heartbeat")
	}
	requests <- svc.ChangeRequest{Cmd: svc.Stop}
	check(svc.StopPending)
	select {
	case <-done:
	case <-timeout:
		t.Fatal("service failed to stop")
	}
}
