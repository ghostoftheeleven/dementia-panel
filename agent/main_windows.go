package main

import (
	"context"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"time"
	"unsafe"

	"github.com/gorilla/websocket"
	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/svc"
)

// The installer supplies an absolute path protected by a service-specific ACL.
const defaultStateDir = ""

func runHelper() bool { return false }

// saveJSON already flushes the temporary file. Directory handles do not
// support FlushFileBuffers on Windows.
func syncDir(string) error { return nil }

func lockRegistration(dir string) (*os.File, error) {
	path, err := windows.UTF16PtrFromString(filepath.Join(dir, "enroll.lock"))
	if err != nil {
		return nil, err
	}
	// No sharing. Windows releases the handle even if the process is killed.
	h, err := windows.CreateFile(path, windows.GENERIC_WRITE, 0, nil, windows.OPEN_ALWAYS, windows.FILE_ATTRIBUTE_NORMAL, 0)
	if errors.Is(err, windows.ERROR_SHARING_VIOLATION) {
		return nil, errors.New("регистрация уже выполняется")
	}
	if err != nil {
		return nil, err
	}
	return os.NewFile(uintptr(h), "enroll.lock"), nil
}

var globalMemoryStatusEx = windows.NewLazySystemDLL("kernel32.dll").NewProc("GlobalMemoryStatusEx")

type memoryStatusEx struct {
	Length, MemoryLoad                               uint32
	TotalPhys, AvailPhys                             uint64
	TotalPageFile, AvailPageFile                     uint64
	TotalVirtual, AvailVirtual, AvailExtendedVirtual uint64
}

func sample() (metrics, error) {
	// Windows has no Linux load average. Send JSON null for load1.
	m := metrics{Version: version, Arch: runtime.GOARCH, Platform: "windows", UptimeSeconds: uint64(windows.DurationSinceBoot() / time.Second)}
	var err error
	if m.Hostname, err = os.Hostname(); err != nil {
		return m, err
	}
	var mem memoryStatusEx
	mem.Length = uint32(unsafe.Sizeof(mem))
	if ok, _, err := globalMemoryStatusEx.Call(uintptr(unsafe.Pointer(&mem))); ok == 0 {
		return m, err
	}
	m.MemoryTotalBytes, m.MemoryAvailableBytes = mem.TotalPhys, mem.AvailPhys
	dir, err := windows.GetWindowsDirectory()
	if err != nil {
		return m, err
	}
	path, err := windows.UTF16PtrFromString(dir)
	if err != nil {
		return m, err
	}
	err = windows.GetDiskFreeSpaceEx(path, &m.DiskFreeBytes, &m.DiskTotalBytes, nil)
	return m, err
}

type service struct {
	client *http.Client
	state  state
}

func (s service) Execute(_ []string, requests <-chan svc.ChangeRequest, status chan<- svc.Status) (bool, uint32) {
	status <- svc.Status{State: svc.StartPending}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan struct{})
	go func() { defer close(done); monitor(ctx, s.client, s.state, agentStateDir) }()
	running := svc.Status{State: svc.Running, Accepts: svc.AcceptStop | svc.AcceptShutdown}
	status <- running
	for request := range requests {
		switch request.Cmd {
		case svc.Interrogate:
			status <- running
		case svc.Stop, svc.Shutdown:
			status <- svc.Status{State: svc.StopPending}
			cancel()
			<-done
			return false, 0
		}
	}
	return false, 0
}

func runAgent(_ context.Context, c *http.Client, s state, dir string) error {
	configureSirena(dir)
	return svc.Run("velafall-agent", service{c, s})
}

// Windows receives only control pings. All commands still arrive via HTTPS.
func runStream(ctx context.Context, s state, _ string, wake chan<- struct{}) {
	reconnect(ctx, func(dial *websocket.Dialer) {
		c := openChannel(ctx, dial, s, map[string]any{"type": "auth", "token": s.Secret, "managed": false}, wake)
		if c == nil {
			return
		}
		defer c.Close()
		stop := context.AfterFunc(ctx, func() { c.Close() })
		defer stop()
		_, _, _ = c.ReadMessage()
	})
}
