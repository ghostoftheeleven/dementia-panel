package main

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// All task names and commands are constants. Panel input selects one of the
// three installer-created tasks and never becomes a command or path.
var defenderActions = map[string]struct {
	name     string
	cooldown time.Duration
}{
	"quick":      {"Velafall-Sirena-quick", 10 * time.Minute},
	"full":       {"Velafall-Sirena-full", 24 * time.Hour},
	"signatures": {"Velafall-Sirena-signatures", time.Hour},
}

var sirenaUUID = regexp.MustCompile("^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")

type windowsJobResult struct {
	ID     string `json:"id"`
	Action string `json:"action"`
	State  string `json:"state"`
}

type responseJournal struct {
	Result    *windowsJobResult
	Recent    map[string]int64
	LastRun   map[string]int64
	StartedAt int64
}

type windowsResponder struct {
	dir     string
	enabled bool
	invalid bool
	journal responseJournal
	task    func(context.Context, string, bool, int64) string
}

func loadResponder(dir string) *windowsResponder {
	ready, _ := os.ReadFile(filepath.Join(dir, "defender.enabled"))
	r := &windowsResponder{dir: filepath.Join(dir, "sirena-state"), enabled: string(ready) == "defender", task: defenderTask}
	data, err := os.ReadFile(filepath.Join(r.dir, "journal.json"))
	if err == nil {
		if json.Unmarshal(data, &r.journal) != nil {
			r.invalid = true
		}
	} else if !os.IsNotExist(err) {
		r.invalid = true
	}
	if r.journal.LastRun == nil {
		r.journal.LastRun = map[string]int64{}
	}
	if r.journal.Recent == nil {
		r.journal.Recent = map[string]int64{}
	}
	return r
}

func (r *windowsResponder) save() error {
	return saveJSON(r.dir, "journal.json", r.journal)
}

// Save unknown *before* dispatch. If the machine or helper stops during
// dispatch, the same request cannot initiate another scan on restart.
func (r *windowsResponder) process(ctx context.Context, job *sirenaJob, now time.Time) (*windowsJobResult, bool) {
	j := &r.journal
	refresh := false
	if prev := j.Result; prev != nil && prev.State == "running" {
		if now.UnixMilli()-j.StartedAt > (6*time.Hour + time.Minute).Milliseconds() {
			prev.State = "unknown"
		} else {
			prev.State = r.task(ctx, prev.Action, false, j.StartedAt)
		}
		if prev.State != "running" {
			_ = r.save()
			refresh = true
		}
	}
	if job == nil || !sirenaUUID.MatchString(job.ID) || (j.Result != nil && j.Result.ID == job.ID) {
		return j.Result, refresh
	}
	policy, known := defenderActions[job.Action]
	if !known && job.Action != "audit" {
		return j.Result, refresh
	}
	result := &windowsJobResult{ID: job.ID, Action: job.Action, State: "denied"}
	if job.ExpiresAt <= now.UnixMilli() || job.ExpiresAt > now.Add(time.Hour).UnixMilli() {
		return result, refresh
	}
	if recent := j.Recent[job.ID]; recent > now.UnixMilli() {
		result.State = "unknown"
		return result, refresh
	}
	if j.Result != nil && j.Result.State == "running" {
		return result, refresh
	}
	if job.Action == "audit" {
		result.State = "succeeded"
		j.Result = result
		return result, true
	}
	if !r.enabled || r.invalid || now.UnixMilli()-j.LastRun[job.Action] < policy.cooldown.Milliseconds() {
		return result, refresh
	}
	for id, until := range j.Recent {
		if until <= now.UnixMilli() {
			delete(j.Recent, id)
		}
	}
	j.Recent[job.ID] = job.ExpiresAt
	j.LastRun[job.Action] = now.UnixMilli()
	j.StartedAt = now.UnixMilli()
	j.Result = result
	result.State = "unknown"
	if err := r.save(); err != nil {
		result.State = "denied"
		return result, refresh
	}
	result.State = r.task(ctx, job.Action, true, j.StartedAt)
	_ = r.save()
	return result, refresh
}

func defenderTask(ctx context.Context, action string, start bool, started int64) string {
	policy, ok := defenderActions[action]
	if !ok {
		return "denied"
	}
	ctx, cancel := context.WithTimeout(ctx, 6*time.Second)
	defer cancel()
	script := `
 $ErrorActionPreference='Stop'
 $svc = New-Object -ComObject Schedule.Service
 $svc.Connect()
 $task=$svc.GetFolder('\').GetTask('` + policy.name + `')
 `
	if start {
		script += `
 if ($task.State -ne 3) { 'denied' }
 else { $null = $task.Run($null); 'running' }
 `
	} else {
		script += `
 if ($task.State -in 2,4) { 'running' }
 elseif ([DateTimeOffset]::new($task.LastRunTime).ToUnixTimeMilliseconds() -lt ` + strconv.FormatInt(started-1000, 10) + `) { 'unknown' }
 elseif ($task.LastTaskResult -eq 0) { 'succeeded' }
 else { 'failed' }
 `
	}
	data, err := localPowerShell(ctx, script)
	if err == nil {
		switch state := strings.TrimSpace(string(data)); state {
		case "running", "denied", "failed", "succeeded":
			return state
		}
	}
	return "unknown"
}
