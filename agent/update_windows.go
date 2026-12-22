package main

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/svc"
	"golang.org/x/sys/windows/svc/mgr"
)

func updateFiles(dir string) updatePaths {
	if !filepath.IsAbs(dir) {
		return updatePaths{}
	}
	return updatePaths{filepath.Join(dir, "velafall-agent.exe"), filepath.Join(dir, "update.request"), filepath.Join(dir, "update.status")}
}

func installedRelease(p updatePaths) string {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, p.binary, "agent-release").Output()
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(out))
}

type systemAgent struct{}

func serviceAction(action string) error {
	m, err := mgr.Connect()
	if err != nil {
		return err
	}
	defer m.Disconnect()
	s, err := m.OpenService("velafall-agent")
	if err != nil {
		return err
	}
	defer s.Close()
	state, err := s.Query()
	if err != nil {
		return err
	}
	if action == "status" {
		if state.State != svc.Running {
			return errors.New("agent offline")
		}
		return nil
	}
	if action == "start" {
		if state.State == svc.Running {
			return nil
		}
		return s.Start()
	}
	if state.State == svc.Stopped {
		return nil
	}
	h, err := windows.OpenProcess(windows.SYNCHRONIZE, false, state.ProcessId)
	if err != nil {
		return err
	}
	defer windows.CloseHandle(h)
	if state.State != svc.StopPending {
		if _, err = s.Control(svc.Stop); err != nil {
			return err
		}
	}
	if result, err := windows.WaitForSingleObject(h, 45000); err != nil || result != windows.WAIT_OBJECT_0 {
		return errors.New("agent stop timeout")
	}
	return nil
}
func (systemAgent) start() error  { return serviceAction("start") }
func (systemAgent) stop() error   { return serviceAction("stop") }
func (systemAgent) healthy() bool { return serviceAction("status") == nil }

func scheduledUpdate() {
	// Run the bootstrap copy so SCM can replace the stopped service executable.
	exe, err := os.Executable()
	if err != nil || !strings.EqualFold(filepath.Base(exe), "update-runner.exe") {
		return
	}
	dir := filepath.Dir(exe)
	lock, err := lockRegistration(dir)
	if err != nil {
		return
	}
	defer lock.Close()
	runUpdater(updateFiles(dir))
}
