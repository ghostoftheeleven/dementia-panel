package main

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"velafall/agent/internal/helper"
)

const defaultStateDir = "/var/lib/velafall-agent"

func syncDir(dir string) error {
	d, err := os.Open(dir)
	if err != nil {
		return err
	}
	defer d.Close()
	return d.Sync()
}

func lockRegistration(dir string) (*os.File, error) {
	lock, err := os.Open(dir)
	if err != nil {
		return nil, err
	}

	if err = syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		lock.Close()
		return nil, errors.New("регистрация уже выполняется")
	}

	return lock, nil
}

func sample() (metrics, error) {
	m := metrics{Version: version, Arch: runtime.GOARCH}
	var err error
	if m.Hostname, err = os.Hostname(); err != nil {
		return m, err
	}
	var stat syscall.Statfs_t
	if err = syscall.Statfs("/", &stat); err != nil {
		return m, err
	}
	m.DiskTotalBytes = stat.Blocks * uint64(stat.Bsize)
	m.DiskFreeBytes = stat.Bavail * uint64(stat.Bsize)
	var uptime, load float64
	for file, dest := range map[string]*float64{"/proc/uptime": &uptime, "/proc/loadavg": &load} {
		data, err := os.ReadFile(file)
		if err != nil {
			return m, err
		}
		if _, err = fmt.Sscan(string(data), dest); err != nil {
			return m, err
		}
	}
	m.Load1 = &load
	m.UptimeSeconds = uint64(uptime)
	data, err := os.ReadFile("/proc/meminfo")
	if err != nil {
		return m, err
	}
	found := 0
	for _, line := range strings.Split(string(data), "\n") {
		var name, unit string
		var kb uint64
		if _, err = fmt.Sscan(line, &name, &kb, &unit); err != nil || unit != "kB" {
			continue
		}
		switch name {
		case "MemTotal:":
			m.MemoryTotalBytes = kb * 1024
			found++
		case "MemAvailable:":
			m.MemoryAvailableBytes = kb * 1024
			found++
		}
	}
	if found != 2 {
		return m, errors.New("нет данных о памяти")
	}
	return m, nil
}

func runHelper() bool {
	if filepath.Base(os.Args[0]) == "velafall-agent-helper" {
		helper.Main(os.Args[1:])
		return true
	}

	return false
}

func runAgent(ctx context.Context, c *http.Client, s state, dir string) error {
	go runStream(ctx, s, dir)
	monitor(ctx, c, s)
	return nil
}
