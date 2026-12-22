param(
  [Parameter(Mandatory)][string]$Panel,
  [Parameter(Mandatory)][ValidatePattern('^[0-9a-f]{64}$')][string]$Amd64,
  [Parameter(Mandatory)][ValidatePattern('^[0-9a-f]{64}$')][string]$Arm64,
  [switch]$Plugins,
  [switch]$Updates
)
$ErrorActionPreference = 'Stop'
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
if (-not ([Security.Principal.WindowsPrincipal]$identity).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw 'Запустите PowerShell от имени администратора.'
}
if ($Panel -notmatch '^https://[a-z0-9.\[\]:-]+$') { throw 'Нужен HTTPS-адрес панели.' }
$name = 'velafall-agent'
$existing = Get-Service -Name $name -ErrorAction SilentlyContinue
if ($Plugins) { $Updates = $true }
if ($existing -and !$Plugins -and !$Updates) { throw 'Служба velafall-agent уже установлена.' }
if ($Plugins) {
  Write-Host 'Sirena сможет читать события защиты Windows, запускать проверки Defender и обновлять его сигнатуры. Панель получит только счётчики и состояние защиты после включения плагина.'
}
$arch = [Environment]::GetEnvironmentVariable('PROCESSOR_ARCHITECTURE', 'Machine')
switch ($arch) {
  'AMD64' { $hash = $Amd64 }
  'ARM64' { $hash = $Arm64 }
  default { throw 'Нужна Windows x64 или ARM64.' }
}
$dir = Join-Path $env:ProgramW6432 'Velafall Agent'
$exe = Join-Path $dir 'velafall-agent.exe'
if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir | Out-Null }
if ((Get-Item -LiteralPath $dir).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Проверьте каталог агента.' }
$command = '"{0}" run --state-dir "{1}"' -f $exe, $dir
$registration = Join-Path $dir 'agent.json'
$marker = Join-Path $dir 'plugins.enabled'
$runner = Join-Path $dir 'update-runner.exe'
$request = Join-Path $dir 'update.request'
$statusFile = Join-Path $dir 'update.status'
foreach ($file in $exe,$registration,$marker,$runner,$request,$statusFile) {
  if ((Test-Path -LiteralPath $file) -and ((Get-Item -LiteralPath $file).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw 'Проверьте файлы агента.'
  }
}
if ($existing) {
  $config = Get-CimInstance Win32_Service -Filter "Name='velafall-agent'"
  if ($config.PathName -ne $command -or $config.StartName -ne 'NT AUTHORITY\LocalService') {
    throw 'Неизвестная конфигурация службы агента.'
  }
  $state = [IO.File]::ReadAllText($registration) | ConvertFrom-Json
  if ($state.panel -ne $Panel -or $state.id -lt 1) { throw 'Агент не зарегистрирован на этой панели.' }
  $state = $null
}
function Enable-DefenderTasks {
  $serviceSid = ([Security.Principal.NTAccount]"NT SERVICE\$name").Translate([Security.Principal.SecurityIdentifier]).Value
  $journal = Join-Path $dir 'sirena-state'
  if (!(Test-Path -LiteralPath $journal)) { New-Item -ItemType Directory -Path $journal | Out-Null }
  if ((Get-Item -LiteralPath $journal).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Проверьте каталог состояния Sirena.' }
  $journalAcl = New-Object Security.AccessControl.DirectorySecurity
  $journalAcl.SetSecurityDescriptorSddlForm("D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;;0x1200ab;;;$serviceSid)(A;OICIIO;0x1301bf;;;$serviceSid)")
  Set-Acl -LiteralPath $journal -AclObject $journalAcl
  $ready = Join-Path $dir 'defender.enabled'
  if (Test-Path -LiteralPath $ready) { Remove-Item -LiteralPath $ready }
  $scanner = Join-Path $env:ProgramW6432 'Windows Defender\MpCmdRun.exe'
  if (!(Test-Path -LiteralPath $scanner -PathType Leaf)) {
    Write-Warning 'Microsoft Defender недоступен. Sirena продолжит выполнять аудит.'
    return
  }
  # Only three fixed, triggerless Defender tasks. The agent can read and start
  # them, but cannot change actions, supply arguments, or change permissions.
  try {
    $scheduler = New-Object -ComObject Schedule.Service
    $scheduler.Connect()
    $root = $scheduler.GetFolder('\')
    $rights = "D:P(A;;FA;;;SY)(A;;FA;;;BA)(A;;GRGX;;;$serviceSid)"
    $commands = @{
      signatures = '-SignatureUpdate'
      quick = '-Scan -ScanType 1'
      full = '-Scan -ScanType 2'
    }
    foreach ($operation in $commands.Keys) {
      $task = $scheduler.NewTask(0)
      $task.Principal.UserId = 'SYSTEM'
      $task.Principal.LogonType = 5
      $task.Settings.AllowDemandStart = $true
      $task.Settings.MultipleInstances = 2
      $task.Settings.ExecutionTimeLimit = 'PT6H'
      $task.Settings.DisallowStartIfOnBatteries = $false
      $task.Settings.StopIfGoingOnBatteries = $false
      $action = $task.Actions.Create(0)
      $action.Path = $scanner
      $action.Arguments = $commands[$operation]
      $null = $root.RegisterTaskDefinition("Velafall-Sirena-$operation", $task, 6, 'SYSTEM', $null, 5, $rights)
    }
    [IO.File]::WriteAllText($ready, 'defender', [Text.Encoding]::ASCII)
  } catch {
    Write-Warning 'Планировщик Windows не смог подготовить задания Defender. Sirena продолжит выполнять аудит.'
  }
}
function Enable-AgentUpdates {
  Write-Host 'Панель сможет запрашивать обновления агента из официальных релизов GitHub.'
  $scheduler = New-Object -ComObject Schedule.Service
  $scheduler.Connect()
  $root = $scheduler.GetFolder('\')
  $task = $scheduler.NewTask(0)
  $task.Principal.UserId = 'SYSTEM'
  $task.Principal.LogonType = 5
  $task.Settings.MultipleInstances = 2
  $task.Settings.ExecutionTimeLimit = 'PT10M'
  $task.Settings.DisallowStartIfOnBatteries = $false
  $task.Settings.StopIfGoingOnBatteries = $false
  $trigger = $task.Triggers.Create(1)
  $trigger.StartBoundary = (Get-Date).AddMinutes(1).ToString('s')
  $trigger.Repetition.Interval = 'PT1M'
  $action = $task.Actions.Create(0)
  $action.Path = $runner
  $action.Arguments = 'self-update'
  # No directory write access. Only the service SID can write this one request file.
  Remove-Item -LiteralPath $request,$statusFile -Force -ErrorAction SilentlyContinue
  $newFile = [IO.File]::Open($request, 'CreateNew', 'Write', 'None')
  $newFile.Dispose()
  & icacls.exe $request /grant "NT SERVICE\${name}:W"
  if ($LASTEXITCODE) { throw 'Не удалось настроить права запроса обновления.' }
  [IO.File]::Copy($exe, $runner, $true)
  $null = $root.RegisterTaskDefinition('Velafall-Agent-Update', $task, 6, 'SYSTEM', $null, 5, 'D:P(A;;FA;;;SY)(A;;FA;;;BA)')
}
function Enable-Sirena {
  Enable-DefenderTasks
  # Only the service SID receives membership. Do not grant access to all LocalService processes.
  $groupSid = [Security.Principal.SecurityIdentifier]'S-1-5-32-573'
  try {
    $serviceSid = ([Security.Principal.NTAccount]"NT SERVICE\$name").Translate([Security.Principal.SecurityIdentifier])
    $members = Get-LocalGroupMember -SID $groupSid
    if ($members.SID -notcontains $serviceSid) {
      Add-LocalGroupMember -SID $groupSid -Member $serviceSid.Value
    }
  } catch {
    Write-Warning 'Не удалось назначить службе чтение журналов событий. Часть счётчиков Sirena может быть недоступна.'
  }
  [IO.File]::WriteAllText($marker, 'sirena', [Text.Encoding]::ASCII)
}
# До регистрации оставляем доступ только у администраторов и SYSTEM.
$acl = New-Object Security.AccessControl.DirectorySecurity
$acl.SetSecurityDescriptorSddlForm('D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)')
if (!$existing) { Set-Acl -LiteralPath $dir -AclObject $acl }
$url = "$Panel/api/agent/binaries/windows-$($arch.ToLowerInvariant()).exe"
$client = New-Object Net.WebClient
try { $data = $client.DownloadData($url) } finally { $client.Dispose() }
$actual = [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($data)).Replace('-','')
if ($actual -ne $hash) { throw 'SHA-256 агента не совпадает.' }
if ($existing) {
  $stage = Join-Path $dir ([IO.Path]::GetRandomFileName())
  $backup = Join-Path $dir ([IO.Path]::GetRandomFileName())
  $hadMarker = Test-Path -LiteralPath $marker
  try {
    [IO.File]::WriteAllBytes($stage, $data)
    $process = if ($config.ProcessId) { Get-Process -Id $config.ProcessId -ErrorAction SilentlyContinue }
    if ($process) { $null = $process.Handle }
    Stop-Service -Name $name
    if ($process -and !$process.WaitForExit(10000)) { throw 'Служба агента не завершилась вовремя.' }
    [IO.File]::Replace($stage, $exe, $backup)
    if ($Updates) { Enable-AgentUpdates }
    if ($Plugins) { Enable-Sirena }
    Start-Service -Name $name
  } catch {
    if (Test-Path -LiteralPath $backup) {
      [IO.File]::Replace($backup, $exe, $stage)
      if (!$hadMarker) { Remove-Item -LiteralPath $marker -ErrorAction SilentlyContinue }
    }
    Start-Service -Name $name -ErrorAction SilentlyContinue
    throw
  } finally {
    Remove-Item -LiteralPath $stage -ErrorAction SilentlyContinue
  }
  Remove-Item -LiteralPath $backup
  Get-Service -Name $name
  return
}
[IO.File]::WriteAllBytes($exe, $data)
$token = Read-Host 'Одноразовый токен' -AsSecureString
$ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($token)
try {
  # Hex token must reach stdin without a BOM, independent of the host profile.
  $OutputEncoding = [Text.Encoding]::ASCII
  [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr) | & $exe enroll --panel $Panel --state-dir $dir
  if ($LASTEXITCODE) { throw 'Не удалось зарегистрировать агент.' }
} finally {
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr)
  $token.Dispose()
}
New-Service -Name $name -BinaryPathName $command -StartupType Disabled -DisplayName 'Velafall Agent' | Out-Null
try {
  & sc.exe config $name obj= 'NT AUTHORITY\LocalService'
  if ($LASTEXITCODE) { throw 'Не удалось настроить учётную запись службы.' }
  & sc.exe sidtype $name unrestricted
  if ($LASTEXITCODE) { throw 'Не удалось включить SID службы.' }
  & icacls.exe $dir /grant "NT SERVICE\${name}:(OI)(CI)RX"
  if ($LASTEXITCODE) { throw 'Не удалось разрешить службе чтение регистрации.' }
  if ($Updates) { Enable-AgentUpdates }
  if ($Plugins) { Enable-Sirena }
  elseif (Test-Path -LiteralPath $marker) { Remove-Item -LiteralPath $marker }
  Set-Service -Name $name -StartupType Automatic
} catch {
  & sc.exe delete $name
  throw
}
Start-Service -Name $name
Get-Service -Name $name
