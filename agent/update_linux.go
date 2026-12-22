package main

import (
	"context"
	"os"
	"os/exec"
	"syscall"
	"time"
)

func updateFiles(dir string) updatePaths {
	if dir != defaultStateDir {
		return updatePaths{}
	}
	return updatePaths{"/usr/local/bin/velafall-agent", "/etc/velafall-agent-updates/request", "/etc/velafall-agent-updates/status"}
}

func installedRelease(_ updatePaths) string { return panelRelease }

type systemAgent struct{}

func systemAction(action string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()
	return exec.CommandContext(ctx, "/usr/bin/systemctl", action, "velafall-agent.service").Run()
}
func (systemAgent) start() error {
	// The managed helper is a long-lived process using the same binary.
	// Reload it on upgrade and rollback without enabling an inactive service.
	var helperErr error
	if _, err := os.Stat("/etc/velafall-agent-helper.installed"); err == nil {
		ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
		defer cancel()
		helperErr = exec.CommandContext(ctx, "/usr/bin/systemctl", "try-restart", "velafall-agent-helper.service").Run()
	}
	if err := systemAction("start"); err != nil {
		return err
	}
	return helperErr
}
func (systemAgent) stop() error   { return systemAction("stop") }
func (systemAgent) healthy() bool { return systemAction("is-active") == nil }

func scheduledUpdate() {
	if os.Geteuid() != 0 {
		return
	}
	lock, err := os.OpenFile("/run/velafall-agent-install.lock", os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return
	}
	defer lock.Close()
	if syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB) != nil {
		return
	}
	paths := updateFiles(defaultStateDir)
	live, err := os.Stat("/proc/self/exe")
	if err != nil {
		return
	}
	installed, err := os.Stat(paths.binary)
	if err != nil || !os.SameFile(live, installed) {
		return
	}
	runUpdater(paths)
}
