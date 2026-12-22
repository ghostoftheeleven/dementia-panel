package main

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestWindowsPluginsRequireInstallerPermission(t *testing.T) {
	previous := collectSirena
	defer func() { collectSirena = previous }()
	collectSirena = nil
	dir := t.TempDir()
	configureSirena(dir)
	if collectSirena != nil {
		t.Fatal("monitoring mode must not collect security indicators")
	}
	if err := os.WriteFile(filepath.Join(dir, "plugins.enabled"), []byte("sirena"), 0600); err != nil {
		t.Fatal(err)
	}
	configureSirena(dir)
	if collectSirena == nil {
		t.Fatal("missing sensor")
	}
}

func TestSirenaCachedAggregateAndDisable(t *testing.T) {
	calls := 0
	ctx := context.Background()
	sensor := windowsSensor(func(context.Context) windowsIndicators {
		calls++
		f := false
		n := 0
		return windowsIndicators{Firewall: &f, FailedLogons: &n}
	})
	off := func() {
		data, err := json.Marshal(sensor(ctx, false))
		if err != nil || string(data) != `{"enabled":false}` {
			t.Fatalf("disabled: %s", data)
		}
	}
	off()
	if calls != 0 {
		t.Fatal("unexpected collection")
	}
	initial := sensor(ctx, true).(windowsIndicators)
	if !initial.Enabled || initial.WindowMinutes != 15 || initial.SampledAt < time.Now().Add(-time.Minute).UnixMilli() {
		t.Fatal("invalid reading")
	}
	if sensor(ctx, true).(windowsIndicators) != initial || calls != 1 {
		t.Fatal("uncached")
	}
	data, err := json.Marshal(initial)
	var reading map[string]any
	if err != nil || json.Unmarshal(data, &reading) != nil || len(reading) != 8 || reading["firewall"] != false || reading["failedLogons"] != float64(0) || reading["defender"] != nil {
		t.Fatalf("invalid wire data %s", data)
	}
	off()
	sensor(ctx, true)
	if calls != 2 {
		t.Fatal("stale reading after re-enable")
	}
}

func TestSirenaCountEventsUnknownChannel(t *testing.T) {
	if countEvents(context.Background(), "Velafall-does-not-exist", "*") != nil {
		t.Fatal("missing channel must not be reported as zero")
	}
}
