// Velafall Agent reports host metrics. Plugin lifecycle operations require the local helper.
package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"crypto/tls"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

const version = "1.5.1"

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
	return syncDir(dir)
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

// Never log the URL, headers or underlying transport error.
func connectionError(err error) error {
	var dns *net.DNSError
	var cert *tls.CertificateVerificationError
	var network net.Error
	switch {
	case errors.As(err, &dns):
		return errors.New("не удалось определить адрес панели (DNS)")
	case errors.As(err, &cert):
		return errors.New("не удалось проверить сертификат панели (TLS)")
	case errors.As(err, &network) && network.Timeout():
		return errors.New("истекло время ожидания ответа панели")
	case errors.Is(err, syscall.ECONNREFUSED):
		return errors.New("панель отклонила подключение")
	default:
		return errors.New("нет соединения с панелью, проверьте адрес и сертификат HTTPS")
	}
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
		return connectionError(err)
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
	lock, err := lockRegistration(dir)
	if err != nil {
		return err
	}
	defer lock.Close()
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

var agentStateDir string
var collectSirena func(context.Context, bool, *sirenaJob) any

type sirenaJob struct {
	ID        string `json:"id"`
	Action    string `json:"action"`
	ExpiresAt int64  `json:"expiresAt"`
}

type schedule struct {
	Update          string     `json:"update,omitempty"`
	SirenaJob       *sirenaJob `json:"sirenaJob,omitempty"`
	Sirena          bool       `json:"sirena,omitempty"`
	Revision        int64      `json:"revision"`
	IntervalSeconds int        `json:"intervalSeconds"`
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
	Update                 *agentUpdate `json:"update,omitempty"`
	Sirena                 any          `json:"sirena,omitempty"`
	AppliedRevision        int64        `json:"appliedRevision"`
	AppliedIntervalSeconds int          `json:"appliedIntervalSeconds"`
	Hostname               string       `json:"hostname"`
	Version                string       `json:"version"`
	Arch                   string       `json:"arch"`
	UptimeSeconds          uint64       `json:"uptimeSeconds"`
	MemoryTotalBytes       uint64       `json:"memoryTotalBytes"`
	MemoryAvailableBytes   uint64       `json:"memoryAvailableBytes"`
	Platform               string       `json:"platform,omitempty"`
	Load1                  *float64     `json:"load1"`
	DiskTotalBytes         uint64       `json:"diskTotalBytes"`
	DiskFreeBytes          uint64       `json:"diskFreeBytes"`
}

func heartbeat(ctx context.Context, c *http.Client, s state, current *schedule) error {
	m, err := sample()
	if err != nil {
		return err
	}
	if collectSirena != nil {
		m.Sirena = collectSirena(ctx, current.Sirena, current.SirenaJob)
		current.SirenaJob = nil
	}
	if agentStateDir != "" {
		m.Update = updateStatus(agentStateDir)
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
	if agentStateDir != "" {
		handleUpdate(agentStateDir, reply.Desired.Update)
	}
	current.apply(reply.Desired)
	return nil
}

func main() {
	if runHelper() {
		return
	}
	if len(os.Args) < 2 || (os.Args[1] != "enroll" && os.Args[1] != "run") {
		log.Fatal("Укажите команду enroll или run")
	}
	flags := flag.NewFlagSet("velafall-agent", flag.ExitOnError)
	dir := flags.String("state-dir", defaultStateDir, "каталог регистрации")
	panel := flags.String("panel", "", "HTTPS-адрес панели")
	flags.Parse(os.Args[2:])
	if defaultStateDir == "" && !filepath.IsAbs(*dir) {
		log.Fatal("Укажите полный путь --state-dir")
	}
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
		if err := enroll(ctx, c, *dir, strings.TrimSuffix(*panel, "/"), readToken(input.Text())); err != nil {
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
	agentStateDir = *dir
	if err = runAgent(ctx, c, s, *dir); err != nil {
		log.Fatal(err)
	}
}

func monitor(ctx context.Context, c *http.Client, s state, dir string) {
	wake := make(chan struct{}, 1)
	go runStream(ctx, s, dir, wake)
	monitorLoop(ctx, c, s, wake)
}

func monitorLoop(ctx context.Context, c *http.Client, s state, wake <-chan struct{}) {
	current := schedule{IntervalSeconds: 20}
	retry := time.Second
	for ctx.Err() == nil {
		started := time.Now()
		previous := current
		var delay time.Duration
		if err := heartbeat(ctx, c, s, &current); err != nil {
			if ctx.Err() != nil {
				return
			}
			log.Print(err)
			delay = retry
			retry = min(5*time.Second, retry*2)
		} else {
			retry = time.Second
			delay = time.Duration(current.IntervalSeconds)*time.Second - time.Since(started)
			// Apply a newly received job and acknowledge settings without waiting a full interval.
			if current.SirenaJob != nil || current.Sirena != previous.Sirena || current.Revision != previous.Revision || current.IntervalSeconds != previous.IntervalSeconds {
				delay = 0
			}
		}
		timer := time.NewTimer(max(0, delay))
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-wake:
			timer.Stop()
		case <-timer.C:
		}
		// Bound repeated wake requests even if a panel misbehaves.
		if remaining := 250*time.Millisecond - time.Since(started); remaining > 0 {
			select {
			case <-ctx.Done():
				return
			case <-time.After(remaining):
			}
		}
	}
}

// Windows PowerShell may prefix redirected input with the UTF-8 byte order mark.
func readToken(line string) string {
	return strings.TrimSpace(strings.TrimPrefix(line, "\ufeff"))
}
