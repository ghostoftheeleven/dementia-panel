// Velafall Agent reports host metrics. Plugin lifecycle operations require the local helper.
package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"time"
	"velafall/agent/internal/helper"
)

const version = "1.1.0"

type state struct {
	Panel  string `json:"panel"`
	Secret string `json:"secret"`
	ID     int64  `json:"id"`
}

func validOrigin(raw string) bool {
	u, err := url.Parse(raw)
	return err == nil && u.Scheme == "https" && u.Hostname() != "" && u.User == nil && raw == "https://"+u.Host
}

func (s state) save(dir string) error {
	return saveJSON(dir, "agent.json", s)
}

func saveJSON(dir, name string, value any) error {
	f, err := os.CreateTemp(dir, ".agent-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	err = json.NewEncoder(f).Encode(value)
	if err == nil {
		err = f.Sync()
	}
	closeErr := f.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	if err = os.Rename(f.Name(), filepath.Join(dir, name)); err != nil {
		return err
	}
	d, err := os.Open(dir)
	if err != nil {
		return err
	}
	defer d.Close()
	return d.Sync()
}

func load(dir string) (state, error) {
	var s state
	data, err := os.ReadFile(filepath.Join(dir, "agent.json"))
	if err != nil {
		return s, err
	}
	if json.Unmarshal(data, &s) == nil && validOrigin(s.Panel) && len(s.Secret) == 64 && s.ID >= 0 {
		if _, err := hex.DecodeString(s.Secret); err == nil {
			return s, nil
		}
	}
	return state{}, errors.New("повреждён файл регистрации")
}

func client(transport http.RoundTripper) *http.Client {
	return &http.Client{Timeout: 15 * time.Second, Transport: transport, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
}

func post(ctx context.Context, c *http.Client, endpoint, secret string, payload, output any) error {
	body, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	if secret != "" {
		req.Header.Set("Authorization", "Bearer "+secret)
	}
	resp, err := c.Do(req)
	if err != nil {
		return errors.New("нет соединения с панелью, проверьте адрес и сертификат HTTPS")
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("ответ панели HTTP %d", resp.StatusCode)
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, 4097))
	if err != nil || len(data) > 4096 || json.Unmarshal(data, output) != nil {
		return errors.New("ошибка формата ответа панели")
	}
	return nil
}

func enroll(ctx context.Context, c *http.Client, dir, panel, token string) error {
	if !validOrigin(panel) || token == "" {
		return errors.New("укажите HTTPS-адрес панели и токен приглашения")
	}
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	lock, err := os.Open(dir)
	if err != nil {
		return err
	}
	defer lock.Close()
	if err = syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		return errors.New("регистрация уже выполняется")
	}
	s, err := load(dir)
	if errors.Is(err, os.ErrNotExist) {
		key := make([]byte, 32)
		if _, err = rand.Read(key); err != nil {
			return err
		}
		s = state{Panel: panel, Secret: hex.EncodeToString(key)}
		// Persist before sending, so a retry after a lost response uses the same key.
		if err = s.save(dir); err != nil {
			return err
		}
	} else if err != nil {
		return err
	}
	if s.Panel != panel {
		return errors.New("агент уже настроен на другую панель")
	}
	if s.ID != 0 {
		return errors.New("агент уже зарегистрирован")
	}
	host, err := os.Hostname()
	if err != nil {
		return err
	}
	payload := map[string]string{"hostname": host, "secret": s.Secret, "token": token}
	var reply struct {
		ID int64 `json:"id"`
	}
	if err = post(ctx, c, panel+"/api/agent/enroll", "", payload, &reply); err != nil {
		return err
	}
	if reply.ID <= 0 {
		return errors.New("неверный идентификатор агента")
	}
	s.ID = reply.ID
	return s.save(dir)
}

type schedule struct {
	Revision        int64 `json:"revision"`
	IntervalSeconds int   `json:"intervalSeconds"`
}

func (s *schedule) apply(next schedule) {
	// Older panels omit desired. Never accept arbitrary polling frequencies.
	// A restored panel may intentionally return an earlier revision.
	if next.Revision <= 0 || next.Revision > (1<<53)-1 {
		return
	}
	switch next.IntervalSeconds {
	case 10, 20, 60:
		*s = next
	}
}

type metrics struct {
	AppliedRevision        int64   `json:"appliedRevision"`
	AppliedIntervalSeconds int     `json:"appliedIntervalSeconds"`
	Hostname               string  `json:"hostname"`
	Version                string  `json:"version"`
	Arch                   string  `json:"arch"`
	UptimeSeconds          uint64  `json:"uptimeSeconds"`
	MemoryTotalBytes       uint64  `json:"memoryTotalBytes"`
	MemoryAvailableBytes   uint64  `json:"memoryAvailableBytes"`
	Load1                  float64 `json:"load1"`
	DiskTotalBytes         uint64  `json:"diskTotalBytes"`
	DiskFreeBytes          uint64  `json:"diskFreeBytes"`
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
	var uptime float64
	for file, dest := range map[string]*float64{"/proc/uptime": &uptime, "/proc/loadavg": &m.Load1} {
		data, err := os.ReadFile(file)
		if err != nil {
			return m, err
		}
		if _, err = fmt.Sscan(string(data), dest); err != nil {
			return m, err
		}
	}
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

func heartbeat(ctx context.Context, c *http.Client, s state, current *schedule) error {
	m, err := sample()
	if err != nil {
		return err
	}
	m.AppliedRevision = current.Revision
	m.AppliedIntervalSeconds = current.IntervalSeconds
	var reply struct {
		Desired schedule `json:"desired"`
		OK      bool     `json:"ok"`
	}
	if err = post(ctx, c, s.Panel+"/api/agent/heartbeat", s.Secret, m, &reply); err != nil {
		return err
	}
	if !reply.OK {
		return errors.New("панель не подтвердила приём метрик")
	}
	current.apply(reply.Desired)
	return nil
}

func main() {
	if filepath.Base(os.Args[0]) == "velafall-agent-helper" {
		helper.Main(os.Args[1:])
		return
	}
	if len(os.Args) < 2 || (os.Args[1] != "enroll" && os.Args[1] != "run") {
		log.Fatal("Укажите команду enroll или run")
	}
	flags := flag.NewFlagSet("velafall-agent", flag.ExitOnError)
	dir := flags.String("state-dir", "/var/lib/velafall-agent", "каталог регистрации")
	panel := flags.String("panel", "", "HTTPS-адрес панели")
	flags.Parse(os.Args[2:])
	if flags.NArg() != 0 {
		log.Fatal("Лишние аргументы")
	}
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, os.Interrupt)
	defer stop()
	c := client(nil)
	if os.Args[1] == "enroll" {
		input := bufio.NewScanner(io.LimitReader(os.Stdin, 4097))
		if !input.Scan() || len(input.Bytes()) > 4096 {
			log.Fatal("Введите токен приглашения через stdin")
		}
		if err := enroll(ctx, c, *dir, strings.TrimSuffix(*panel, "/"), strings.TrimSpace(input.Text())); err != nil {
			log.Fatal(err)
		}
		return
	}
	s, err := load(*dir)
	if err != nil {
		log.Fatal(err)
	}
	if s.ID == 0 {
		log.Fatal("Завершите регистрацию агента")
	}
	go runStream(ctx, s, *dir)
	current := schedule{IntervalSeconds: 20}
	ticker := time.NewTicker(20 * time.Second)
	defer ticker.Stop()
	for {
		interval := current.IntervalSeconds
		if err := heartbeat(ctx, c, s, &current); err != nil && ctx.Err() == nil {
			log.Print(err)
		}
		if interval != current.IntervalSeconds {
			ticker.Reset(time.Duration(current.IntervalSeconds) * time.Second)
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}
