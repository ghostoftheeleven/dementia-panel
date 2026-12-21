package helper

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
)

// Units must be specific to the approved plugin. Never accept arbitrary system
// unit names, arguments, drop-ins or aliases from the network.
func unitAllowed(r request) bool {
	return pluginName.MatchString(r.Plugin) && r.Plugin != "agent" && r.Plugin != "agent-helper" &&
		r.Plugin != "panel" && r.Container == "velafall-"+r.Plugin+".service"
}
func systemctl(ctx context.Context, args ...string) (string, error) {
	cmd := exec.CommandContext(ctx, "/usr/bin/systemctl", args...)
	cmd.Env = []string{"LANG=C", "PATH=/usr/sbin:/usr/bin:/sbin:/bin", "SYSTEMD_PAGER=cat"}
	data, err := cmd.Output()
	return strings.TrimSpace(string(data)), err
}
func unitFingerprint(ctx context.Context, r request) (string, error) {
	invalid := errors.New("only a dedicated root-owned plugin unit is supported")
	if !unitAllowed(r) {
		return "", invalid
	}
	path := filepath.Join("/etc/systemd/system", r.Container)
	fi, err := os.Lstat(path)
	if err != nil || !fi.Mode().IsRegular() || fi.Sys().(*syscall.Stat_t).Uid != 0 || fi.Mode().Perm()&0022 != 0 || fi.Size() > 65536 {
		return "", invalid
	}
	for key, expected := range map[string]string{"FragmentPath": path, "DropInPaths": "", "Id": r.Container, "NeedDaemonReload": "no"} {
		value, err := systemctl(ctx, "show", "--property="+key, "--value", r.Container)
		if err != nil || value != expected {
			return "", invalid
		}
	}
	body, err := os.ReadFile(path)
	if err != nil {
		return "", err
	}
	return fmt.Sprintf("%x", sha256.Sum256(body)), nil
}
func handleUnit(ctx context.Context, r request, fingerprint string) reply {
	actual, err := unitFingerprint(ctx, r)
	if err != nil || fingerprint != actual {
		return reply{Error: "denied"}
	}
	switch r.Action {
	case "start", "stop", "restart":
		if _, err = systemctl(ctx, r.Action, r.Container); err != nil {
			return reply{Error: "failed"}
		}
	case "status":
	default:
		return reply{Error: "denied"}
	}
	status, err := systemctl(ctx, "show", "--property=ActiveState", "--value", r.Container)
	if err == nil && status == "active" {
		return reply{OK: true, State: "running"}
	}
	if err == nil && status == "inactive" {
		return reply{OK: true, State: "stopped"}
	}
	return reply{Error: "failed"}
}
