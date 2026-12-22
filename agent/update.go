package main

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"time"
)

// Set by build.sh. Development builds cannot request release updates.
var panelRelease string

const releaseRepo = "ghostoftheeleven/velafall-panel"

var releasePattern = regexp.MustCompile(`^v(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})$`)
var noncePattern = regexp.MustCompile(`^[1-9][0-9]{0,9}$`)

func updateRelease(current, request string) string {
	release, id, ok := strings.Cut(request, ":")
	if !ok || !noncePattern.MatchString(id) {
		return ""
	}
	if _, err := strconv.ParseInt(id, 10, 32); err != nil {
		return ""
	}
	from, to := releasePattern.FindStringSubmatch(current), releasePattern.FindStringSubmatch(release)
	if from == nil || to == nil {
		return ""
	}
	for i := 1; i < 4; i++ {
		a, _ := strconv.Atoi(from[i])
		b, _ := strconv.Atoi(to[i])
		if b > a {
			return release
		}
		if b < a {
			return ""
		}
	}
	return ""
}

type agentUpdate struct {
	Release string `json:"release"`
	State   string `json:"state"`
	Target  string `json:"target,omitempty"`
}

type updatePaths struct{ binary, request, status string }

func smallFile(path string) string {
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() || info.Size() > 128 {
		return ""
	}
	f, err := os.Open(path)
	if err != nil {
		return ""
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, 129))
	if err != nil || len(data) > 128 {
		return ""
	}
	return string(data)
}

func updateStatus(dir string) *agentUpdate {
	paths := updateFiles(dir)
	if !releasePattern.MatchString(panelRelease) || paths.request == "" {
		return nil
	}
	if info, err := os.Lstat(paths.request); err != nil || !info.Mode().IsRegular() {
		return nil
	}
	state, target, _ := strings.Cut(smallFile(paths.status), " ")
	_, queued, _ := strings.Cut(paths.freshRequest(), " ")
	if state == "pending" {
		if info, err := os.Lstat(paths.status); err != nil || time.Since(info.ModTime()) > 10*time.Minute {
			state = "failed"
		}
	}
	if state != "pending" && queued != "" && queued != target && updateRelease(panelRelease, queued) != "" {
		state, target = "pending", queued
	}
	if (state != "pending" && state != "failed") || updateRelease("v0.0.0", target) == "" {
		state, target = "idle", ""
	}
	return &agentUpdate{panelRelease, state, target}
}

// The nonprivileged service may only write this one fixed file. Write the new
// running release only after a successful authenticated heartbeat.
func handleUpdate(dir, desired string) {
	if updateStatus(dir) == nil {
		return
	}
	paths := updateFiles(dir)
	if updateRelease(panelRelease, desired) == "" {
		desired = ""
	}
	msg := panelRelease + " " + desired
	if desired == "" && smallFile(paths.request) == msg {
		return
	}
	f, err := os.OpenFile(paths.request, os.O_WRONLY|os.O_TRUNC, 0)
	if err != nil {
		return
	}
	defer f.Close()
	if _, err = f.WriteString(msg); err == nil {
		f.Sync()
	}
}

func fixedGet(ctx context.Context, c *http.Client, link string, limit int64, allowAsset bool) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, link, nil)
	if err != nil {
		return nil, err
	}
	resp, err := c.Do(req)
	// Retry only a transient failed GET before any local change.
	if err != nil && ctx.Err() == nil {
		resp, err = c.Do(req.Clone(ctx))
	}
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if allowAsset && resp.StatusCode == 302 {
		dest, e := url.Parse(resp.Header.Get("Location"))
		if e != nil || dest.Scheme != "https" || dest.Host != "release-assets.githubusercontent.com" || dest.User != nil {
			return nil, errors.New("asset origin")
		}
		return fixedGet(ctx, c, dest.String(), limit, false)
	}
	if resp.StatusCode != 200 {
		return nil, errors.New("release unavailable")
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	if err != nil || len(data) == 0 || int64(len(data)) > limit {
		return nil, errors.New("release size")
	}
	return data, nil
}

func fetchUpdate(ctx context.Context, transport http.RoundTripper, release string) ([]byte, error) {
	if !releasePattern.MatchString(release) {
		return nil, errors.New("release version")
	}
	name := runtime.GOOS + "-" + runtime.GOARCH
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	c := client(transport)
	c.Timeout = 5 * time.Minute
	raw, err := fixedGet(ctx, c, "https://api.github.com/repos/"+releaseRepo+"/releases/tags/"+release, 1<<20, false)
	if err != nil {
		return nil, err
	}
	var info struct {
		Tag               string `json:"tag_name"`
		Draft, Prerelease bool
		Assets            []struct{ Name, Digest string }
	}
	if json.Unmarshal(raw, &info) != nil || info.Tag != release || info.Draft || info.Prerelease {
		return nil, errors.New("release metadata")
	}
	digest := ""
	for _, a := range info.Assets {
		if a.Name == name {
			digest = a.Digest
			break
		}
	}
	if len(digest) != 71 || !strings.HasPrefix(digest, "sha256:") {
		return nil, errors.New("release digest")
	}
	data, err := fixedGet(ctx, c, "https://github.com/"+releaseRepo+"/releases/download/"+release+"/"+name, 24<<20, true)
	if err != nil {
		return nil, errors.New("agent download failed")
	}
	if fmt.Sprintf("sha256:%x", sha256.Sum256(data)) != digest {
		return nil, errors.New("agent mismatch")
	}
	return data, nil
}

func (p updatePaths) report(value string) error {
	f, err := os.CreateTemp(filepath.Dir(p.status), ".update-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	if _, err = f.WriteString(value); err == nil {
		err = f.Chmod(0644)
	}
	if err == nil {
		err = f.Sync()
	}
	if e := f.Close(); err == nil {
		err = e
	}
	if err != nil {
		return err
	}
	return os.Rename(f.Name(), p.status)
}

type updateService interface {
	stop() error
	start() error
	healthy() bool
}

func (p updatePaths) install(s updateService, data []byte, release string, wait time.Duration) error {
	f, err := os.CreateTemp(filepath.Dir(p.binary), ".agent-new-*.exe")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	if _, err = f.Write(data); err == nil {
		err = f.Chmod(0755)
	}
	if err == nil {
		err = f.Sync()
	}
	if e := f.Close(); err == nil {
		err = e
	}
	if err != nil {
		return err
	}
	backup := p.binary + ".previous"
	// Backup before replacement. Rename is atomic on the installation volume.
	if err = os.Remove(backup); err != nil && !os.IsNotExist(err) {
		return err
	}
	if err = os.Link(p.binary, backup); err != nil {
		return err
	}
	if err = s.stop(); err != nil {
		s.start()
		return err
	}
	if err = os.Rename(f.Name(), p.binary); err != nil {
		s.start()
		return err
	}
	if s.start() == nil {
		until := time.Now().Add(wait)
		for time.Now().Before(until) {
			if strings.HasPrefix(smallFile(p.request), release+" ") && s.healthy() {
				os.Remove(backup)
				return nil
			}
			time.Sleep(time.Second)
		}
	}
	if err = s.stop(); err != nil {
		return err
	}
	if err = os.Rename(backup, p.binary); err != nil {
		return err
	}
	if err = s.start(); err != nil {
		return err
	}
	return errors.New("agent rollback")
}

// Only a recent successful heartbeat may trigger a replacement. A stale
// request left by an offline, stopped or revoked installation is inert.
func (p updatePaths) freshRequest() string {
	info, err := os.Lstat(p.request)
	if err != nil {
		return ""
	}
	age := time.Since(info.ModTime())
	if age < 0 || age > 100*time.Second {
		return ""
	}
	return smallFile(p.request)
}

func runUpdater(p updatePaths) {
	raw := p.freshRequest()
	if raw == "" {
		return
	}
	current, target, _ := strings.Cut(raw, " ")
	release := updateRelease(current, target)
	state, attempted, _ := strings.Cut(smallFile(p.status), " ")
	if release == "" {
		if state == "pending" && strings.HasPrefix(attempted, current+":") && installedRelease(p) == current && (systemAgent{}).healthy() {
			p.report("idle")
		}
		return
	}
	if attempted == target {
		if state == "pending" {
			p.report("failed " + target)
		}
		return
	}
	if installedRelease(p) != current {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()
	if p.report("pending "+target) != nil {
		return
	}
	data, err := fetchUpdate(ctx, nil, release)
	if err == nil && raw == p.freshRequest() && installedRelease(p) == current && (systemAgent{}).healthy() {
		err = p.install(systemAgent{}, data, release, 90*time.Second)
		if err == nil {
			p.report("idle")
			return
		}
	}
	p.report("failed " + target)
}

func init() {
	if len(os.Args) != 2 {
		return
	}
	switch os.Args[1] {
	case "agent-release":
		fmt.Println(panelRelease)
		os.Exit(0)
	case "self-update":
		scheduledUpdate()
		os.Exit(0)
	}
}
