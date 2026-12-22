package main

import (
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sync"
	"syscall"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

// Only aggregate counts and security indicators leave the machine.
// Nil means unknown (e.g. unavailable provider or insufficient permissions).
type windowsIndicators struct {
	Response          bool              `json:"response"`
	Job               *windowsJobResult `json:"job,omitempty"`
	SignatureAgeDays  *int              `json:"signatureAgeDays"`
	LastQuickScanDays *int              `json:"lastQuickScanDays"`
	LastFullScanDays  *int              `json:"lastFullScanDays"`
	TamperProtection  *bool             `json:"tamperProtection"`
	UAC               *bool             `json:"uac"`
	SecureBoot        *bool             `json:"secureBoot"`
	NLA               *bool             `json:"nla"`
	Lockouts          *int              `json:"lockouts"`
	LogClears         *int              `json:"logClears"`
	Enabled           bool              `json:"enabled"`
	SampledAt         int64             `json:"sampledAt"`
	WindowMinutes     int               `json:"windowMinutes"`
	Defender          *bool             `json:"defender"`
	Firewall          *bool             `json:"firewall"`
	RDP               *bool             `json:"rdp"`
	FailedLogons      *int              `json:"failedLogons"`
	Threats           *int              `json:"threats"`
}

func configureSirena(dir string) {
	marker, err := os.ReadFile(filepath.Join(dir, "plugins.enabled"))
	if err != nil || string(marker) != "sirena" {
		return
	}
	collectSirena = windowsSensor(readIndicators, loadResponder(dir))
}

// Keep resource use independent of the heartbeat frequency. After disabling,
// discard the cached sample so re-enabling starts a fresh observation.
func windowsSensor(probe func(context.Context) windowsIndicators, responder *windowsResponder) func(context.Context, bool, *sirenaJob) any {
	var mu sync.Mutex
	var last time.Time
	var data windowsIndicators
	return func(ctx context.Context, enabled bool, job *sirenaJob) any {
		mu.Lock()
		defer mu.Unlock()
		if !enabled {
			data = windowsIndicators{}
			last = time.Time{}
			return map[string]bool{"enabled": false}
		}
		result, refresh := responder.process(ctx, job, time.Now())
		if refresh || time.Since(last) >= time.Minute {
			last = time.Now()
			data = probe(ctx)
			data.Enabled, data.SampledAt, data.WindowMinutes = true, last.UnixMilli(), 15
		}
		data.Response = responder.enabled && !responder.invalid
		data.Job = result
		return data
	}
}

var (
	eventAPI = windows.NewLazySystemDLL("wevtapi.dll")
	evtQuery = eventAPI.NewProc("EvtQuery")
	evtNext  = eventAPI.NewProc("EvtNext")
	evtClose = eventAPI.NewProc("EvtClose")
)

// Event handles are counted and closed without rendering the event bodies.
func countEvents(ctx context.Context, channel, query string) *int {
	// Query handles must be consumed by their creating thread.
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	path, _ := windows.UTF16PtrFromString(channel)
	filter, _ := windows.UTF16PtrFromString(query)
	// EvtQueryChannelPath | EvtQueryReverseDirection
	result, _, _ := evtQuery.Call(0, uintptr(unsafe.Pointer(path)), uintptr(unsafe.Pointer(filter)), 0x201)
	if result == 0 {
		return nil
	}
	defer evtClose.Call(result)
	count := 0
	for count < 1000 {
		if ctx.Err() != nil {
			return nil
		}
		var events [25]uintptr
		var n uint32
		ok, _, err := evtNext.Call(result, uintptr(len(events)), uintptr(unsafe.Pointer(&events[0])), 500, 0, uintptr(unsafe.Pointer(&n)))
		if ok == 0 {
			if err == windows.ERROR_NO_MORE_ITEMS {
				return &count
			}
			return nil
		}
		if n == 0 {
			return nil
		}
		for _, handle := range events[:n] {
			evtClose.Call(handle)
		}
		count += int(n)
	}
	count = 1000
	return &count
}

func registryFlag(path, name string, on uint64) *bool {
	key, err := registry.OpenKey(registry.LOCAL_MACHINE, path, registry.QUERY_VALUE)
	if err != nil {
		return nil
	}
	defer key.Close()
	value, _, err := key.GetIntegerValue(name)
	if err != nil || value > 1 {
		return nil
	}
	allowed := value == on
	return &allowed
}

// This local probe is immutable. No panel-supplied values, commands, profiles,
// execution-policy changes or remote connections are involved.
const localHealthProbe = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$firewall = $null
$defender = $null
$status = $null
try {
 $policy = New-Object -ComObject HNetCfg.FwPolicy2
 $active = $policy.CurrentProfileTypes
 if ($active -band 7) {
   $healthy = $true
   foreach ($p in 1,2,4) {
     if (($active -band $p) -and !$policy.FirewallEnabled($p)) { $healthy = $false }
   }
   $firewall = $healthy
 }
} catch {}
try {
 $status = Defender\Get-MpComputerStatus
 if ($null -ne $status.RealTimeProtectionEnabled) {
   $defender = [bool]$status.RealTimeProtectionEnabled
 }
} catch {}
@{
 firewall=$firewall
 defender=$defender
 signatureAgeDays=$status.AntivirusSignatureAge
 lastQuickScanDays=$status.QuickScanAge
 lastFullScanDays=$status.FullScanAge
 tamperProtection=$status.IsTamperProtected
} | ConvertTo-Json -Compress
`

func readIndicators(ctx context.Context) windowsIndicators {
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	var data windowsIndicators
	data.RDP = registryFlag(`SYSTEM\CurrentControlSet\Control\Terminal Server`, "fDenyTSConnections", 0)
	data.NLA = registryFlag(`SYSTEM\CurrentControlSet\Control\Terminal Server\WinStations\RDP-Tcp`, "UserAuthentication", 1)
	data.UAC = registryFlag(`SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System`, "EnableLUA", 1)
	data.SecureBoot = registryFlag(`SYSTEM\CurrentControlSet\Control\SecureBoot\State`, "UEFISecureBootEnabled", 1)
	data.Lockouts = countEvents(ctx, "Security", "*[System[(EventID=4740) and TimeCreated[timediff(@SystemTime) <= 900000]]]")
	data.LogClears = countEvents(ctx, "Security", "*[System[(EventID=1102) and TimeCreated[timediff(@SystemTime) <= 900000]]]")
	data.FailedLogons = countEvents(ctx, "Security", "*[System[(EventID=4625) and TimeCreated[timediff(@SystemTime) <= 900000]]]")
	data.Threats = countEvents(ctx, `Microsoft-Windows-Windows Defender/Operational`, "*[System[(EventID=1116) and TimeCreated[timediff(@SystemTime) <= 900000]]]")
	var health windowsIndicators
	if out, err := localPowerShell(ctx, localHealthProbe); err == nil && json.Unmarshal(out, &health) == nil {
		data.Defender, data.Firewall = health.Defender, health.Firewall
		data.SignatureAgeDays = validAge(health.SignatureAgeDays)
		data.LastQuickScanDays = validAge(health.LastQuickScanDays)
		data.LastFullScanDays = validAge(health.LastFullScanDays)
		data.TamperProtection = health.TamperProtection
	}
	return data
}

func validAge(days *int) *int {
	if days == nil || *days < 0 || *days > 36500 {
		return nil
	}
	return days
}

func localPowerShell(ctx context.Context, script string) ([]byte, error) {
	system, err := windows.GetSystemDirectory()
	if err != nil {
		return nil, err
	}
	command := exec.CommandContext(ctx, filepath.Join(system, "WindowsPowerShell", "v1.0", "powershell.exe"), "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script)
	command.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	command.WaitDelay = time.Second
	command.Dir = system
	command.Env = append(os.Environ(), "PSModulePath="+filepath.Join(system, "WindowsPowerShell", "v1.0", "Modules"))
	return command.Output()
}
