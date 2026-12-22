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
	}, loadResponder(t.TempDir()))
	off := func() {
		data, err := json.Marshal(sensor(ctx, false, nil))
		if err != nil || string(data) != `{"enabled":false}` {
			t.Fatalf("disabled: %s", data)
		}
	}
	off()
	if calls != 0 {
		t.Fatal("unexpected collection")
	}
	initial := sensor(ctx, true, nil).(windowsIndicators)
	if !initial.Enabled || initial.WindowMinutes != 15 || initial.SampledAt < time.Now().Add(-time.Minute).UnixMilli() {
		t.Fatal("invalid reading")
	}
	if sensor(ctx, true, nil).(windowsIndicators) != initial || calls != 1 {
		t.Fatal("uncached")
	}
	data, err := json.Marshal(initial)
	var reading map[string]any
	if err != nil || json.Unmarshal(data, &reading) != nil || len(reading) != 18 || reading["firewall"] != false || reading["failedLogons"] != float64(0) || reading["defender"] != nil {
		t.Fatalf("invalid wire data %s", data)
	}
	off()
	sensor(ctx, true, nil)
	if calls != 2 {
		t.Fatal("stale reading after re-enable")
	}
}

func TestSirenaCountEventsUnknownChannel(t *testing.T) {
	if countEvents(context.Background(), "Velafall-does-not-exist", "*") != nil {
		t.Fatal("missing channel must not be reported as zero")
	}
}

func TestDefenderJobDeduplicationAndBounds(t *testing.T) {
	dir := t.TempDir()
	if err := os.Mkdir(filepath.Join(dir, "sirena-state"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "defender.enabled"), []byte("defender"), 0600); err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	now := time.Now()
	job := &sirenaJob{ID: "80808080-1234-4789-abcd-000000000001", Action: "quick", ExpiresAt: now.Add(15 * time.Minute).UnixMilli()}
	r := loadResponder(dir)
	starts := 0
	fake := func(_ context.Context, action string, start bool, _ int64) string {
		if action != "quick" {
			t.Fatal("unexpected action")
		}
		if start {
			starts++
			afterCrash := loadResponder(dir)
			afterCrash.task = func(context.Context, string, bool, int64) string { t.Fatal("replayed"); return "" }
			if result, _ := afterCrash.process(ctx, job, now); result.State != "unknown" {
				t.Fatal("unknown action must not replay")
			}
			return "running"
		}
		return "succeeded"
	}
	r.task = fake
	if result, _ := r.process(ctx, job, now); result.State != "running" {
		t.Fatal(result)
	}
	r = loadResponder(dir)
	r.task = fake
	if result, refresh := r.process(ctx, nil, now); result.State != "succeeded" || !refresh {
		t.Fatal(result)
	}
	job.ID = "80808080-1234-4789-abcd-000000000002"
	if result, _ := r.process(ctx, job, now); result.State != "denied" {
		t.Fatal("cooldown missing")
	}
	job.Action = "full"
	job.ExpiresAt = now.UnixMilli()
	if result, _ := r.process(ctx, job, now); result.State != "denied" {
		t.Fatal("expired job")
	}
	job.Action = "cmd"
	job.ExpiresAt = now.Add(time.Minute).UnixMilli()
	if result, _ := r.process(ctx, job, now); result.Action == "cmd" {
		t.Fatal("unknown action")
	}
	if starts != 1 {
		t.Fatal(starts)
	}
}

func TestAuditRefreshDoesNotRequireDefender(t *testing.T) {
	calls := 0
	sensor := windowsSensor(func(context.Context) windowsIndicators { calls++; return windowsIndicators{} }, loadResponder(t.TempDir()))
	ctx := context.Background()
	sensor(ctx, true, nil)
	job := &sirenaJob{ID: "80808080-1234-4789-abcd-000000000001", Action: "audit", ExpiresAt: time.Now().Add(time.Minute).UnixMilli()}
	report := sensor(ctx, true, job).(windowsIndicators)
	if report.Response || report.Job == nil || report.Job.State != "succeeded" || calls != 2 {
		t.Fatal(report)
	}
	sensor(ctx, true, job)
	if calls != 2 {
		t.Fatal("duplicate refresh")
	}
}
