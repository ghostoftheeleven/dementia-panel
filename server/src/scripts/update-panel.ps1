# Обновление панели из интерфейса на Windows (docs/releases.md, docs/windows.md). Запускается панелью через запланированную
# задачу DementiaPanelUpdate отдельно от службы: install.ps1 останавливает dementia, и процесс обновления не должен
# остановиться вместе с ней.
#
#   update-panel.ps1 КАТАЛОГ_ПАНЕЛИ КАТАЛОГ_СОСТОЯНИЯ ВЕРСИЯ ТЕКУЩАЯ_ВЕРСИЯ
#
# Контракт совпадает с update-panel.sh: тег релиза, install.ps1 из него, резервная копия БД, откат при сбое,
# состояние — КАТАЛОГ_СОСТОЯНИЯ\status.json, журнал — update.log там же (UTF-8 без BOM в обоих файлах).
$ErrorActionPreference = 'Continue'
try { [Console]::OutputEncoding = New-Object Text.UTF8Encoding $false } catch {}
$env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + $env:Path

$InstallDir = $args[0]
$StateDir = $args[1]
$Target = $args[2]
$From = $args[3]

$StatusFile = Join-Path $StateDir 'status.json'
$LogFile = Join-Path $StateDir 'update.log'
$StartedAt = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
$VersionRe = '^v\d{1,4}\.\d{1,4}\.\d{1,6}$'

if ($Target -notmatch $VersionRe) { [Console]::Error.WriteLine("Некорректная версия: $Target"); exit 2 }
if ($From -notmatch $VersionRe) { $From = 'unknown' }

New-Item -ItemType Directory -Path $StateDir -Force | Out-Null
$Utf8NoBom = New-Object Text.UTF8Encoding $false

# PS 5.1 пишет UTF-16 через Out-File/>> — журнал и статус только через [IO.File] UTF-8 без BOM
function Write-Log($line) {
  [IO.File]::AppendAllText($LogFile, "$line`r`n", $Utf8NoBom)
}

function Write-Status($state, $message) { # сообщения только из этого файла, без кавычек и переводов строк
  $finished = 'null'
  if ($state -ne 'running') { $finished = '"' + (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ') + '"' }
  $msg = ($message -replace '\\', '\\' -replace '"', '\"')
  $json = '{"state":"' + $state + '","from":"' + $From + '","to":"' + $Target + '","started_at":"' + $StartedAt + '","finished_at":' + $finished + ',"message":"' + $msg + '"}'
  $tmp = "$StatusFile.tmp"
  [IO.File]::WriteAllText($tmp, $json + "`n", $Utf8NoBom)
  Move-Item -Force $tmp $StatusFile
}

[IO.File]::WriteAllText($LogFile, '', $Utf8NoBom)
Write-Status 'running' "Обновление до $Target"
Write-Log "=== Обновление панели $From → $Target ($StartedAt)"

$GitExe = (Get-Command git.exe -ErrorAction SilentlyContinue).Source
if (-not $GitExe) { $GitExe = 'git.exe' }
function Invoke-Git {
  param([string[]]$Arguments)
  $safeDir = ($InstallDir -replace '\\', '/')
  & $GitExe '-c' "safe.directory=$safeDir" '-C' $InstallDir @Arguments 2>&1 | ForEach-Object { Write-Log ([string]$_) }
  return $LASTEXITCODE
}

function Get-PanelPort { # порт из server\.env (по умолчанию 3001)
  $envFile = Join-Path $InstallDir 'server\.env'
  if (Test-Path $envFile) {
    foreach ($line in (Get-Content $envFile -ErrorAction SilentlyContinue)) {
      if ($line -match '^\s*(export\s+)?PORT\s*=\s*(\d{1,5})') { return $Matches[2] }
    }
  }
  return '3001'
}

function Test-PanelUp { # ждёт ответа /api/health до 60 секунд
  $port = Get-PanelPort
  for ($i = 0; $i -lt 60; $i++) {
    $service = Get-Service dementia -ErrorAction SilentlyContinue
    if (-not $service -or $service.Status -ne 'Running' -or -not $service.CanStop) {
      Start-Sleep 1
      continue
    }
    try {
      Invoke-WebRequest -UseBasicParsing -Uri "http://127.0.0.1:$port/api/health" -TimeoutSec 2 | Out-Null
      return $true
    } catch { Start-Sleep 1 }
  }
  return $false
}

function Ensure-Running { # панель не должна остаться остановленной
  if ((Get-Service dementia -ErrorAction SilentlyContinue).Status -ne 'Running') {
    try { Start-Service dementia -ErrorAction Stop } catch {}
  }
}

$oldRev = ''
$oldRevOut = & $GitExe '-c' "safe.directory=$($InstallDir -replace '\\','/')" '-C' $InstallDir rev-parse HEAD 2>$null
if ($LASTEXITCODE -eq 0) { $oldRev = ($oldRevOut | Select-Object -First 1) }
if (-not $oldRev) {
  Write-Status 'failed' 'Каталог панели не является клоном git: обновите панель командой установки из PowerShell'
  exit 1
}

Write-Log "--- Получение релиза $Target"
$installPs1 = Join-Path $StateDir 'install.ps1'
if ((Invoke-Git @('fetch', '--no-tags', 'origin', "+refs/tags/${Target}:refs/tags/${Target}")) -ne 0) {
  Ensure-Running
  Write-Status 'failed' "Не удалось скачать релиз $Target с GitHub. Панель работает на прежней версии"
  exit 1
}
# install.ps1 из тега — байт в байт (перенаправление PowerShell портило бы кодировку, поэтому вывод пишет сам git)
$catArgs = '-c', "`"safe.directory=$($InstallDir -replace '\\','/')`"", '-C', "`"$InstallDir`"", 'cat-file', 'blob', "refs/tags/${Target}:install.ps1"
$catProc = Start-Process $GitExe -ArgumentList $catArgs -RedirectStandardOutput $installPs1 -NoNewWindow -Wait -PassThru
if ($catProc.ExitCode -ne 0 -or -not (Test-Path $installPs1)) {
  Ensure-Running
  Write-Status 'failed' "Не удалось извлечь install.ps1 релиза $Target. Панель работает на прежней версии"
  exit 1
}

# Резервные копии БД, которые install.ps1 сделает в этом запуске, — с отметкой времени не раньше этой
$StartStamp = Get-Date -Format 'yyyyMMdd-HHmmss'

Write-Log "--- Установка $Target (install.ps1)"
$env:PANEL_UPDATE_REF = $Target
$env:PANEL_NONINTERACTIVE = '1'
$env:DEMENTIA_UPDATE_MANAGED = '1'
$previousInstallDir = $env:DEMENTIA_INSTALL_DIR
$env:DEMENTIA_INSTALL_DIR = $InstallDir
try {
  Push-Location $InstallDir
  $psExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
  & $psExe -NoProfile -ExecutionPolicy Bypass -File $installPs1 2>&1 | ForEach-Object { Write-Log ([string]$_) }
  $rc = $LASTEXITCODE
} finally {
  Pop-Location -ErrorAction SilentlyContinue
  Remove-Item Env:PANEL_UPDATE_REF -ErrorAction SilentlyContinue
  Remove-Item Env:PANEL_NONINTERACTIVE -ErrorAction SilentlyContinue
  Remove-Item Env:DEMENTIA_UPDATE_MANAGED -ErrorAction SilentlyContinue
  $env:DEMENTIA_INSTALL_DIR = $previousInstallDir
}
Remove-Item $installPs1 -Force -ErrorAction SilentlyContinue

if ($rc -eq 0 -and (Test-PanelUp)) {
  Write-Log "=== Панель обновлена до $Target"
  Write-Status 'success' "Панель обновлена до $Target"
  exit 0
}
Write-Log "=== install.ps1 завершился с кодом $rc"

$newRevOut = & $GitExe '-c' "safe.directory=$($InstallDir -replace '\\','/')" '-C' $InstallDir rev-parse HEAD 2>$null
$newRev = if ($LASTEXITCODE -eq 0) { ($newRevOut | Select-Object -First 1) } else { '' }
if ($newRev -eq $oldRev) {
  # Код не менялся: прежняя версия цела, достаточно убедиться, что она запущена
  Ensure-Running
  Write-Status 'failed' 'Обновление не выполнено, код панели не менялся. Подробности в журнале'
  exit 1
}

Write-Log "--- Откат на прежнюю версию ($oldRev)"
Write-Status 'running' "Обновление не удалось, откат на $From"
try {
  $service = Get-Service dementia -ErrorAction SilentlyContinue
  if ($service -and $service.Status -ne 'Stopped') {
    $deadline = [Diagnostics.Stopwatch]::StartNew()
    $stopError = ''
    do {
      $service.Refresh()
      if ($service.Status -eq 'Stopped') { break }
      if ($service.CanStop -and $service.Status -ne 'StopPending') {
        try { $service.Stop() } catch { $stopError = $_.Exception.GetBaseException().Message }
      }
      Start-Sleep -Milliseconds 500
    } while ($deadline.Elapsed.TotalSeconds -lt 45)
    if ($service.Status -ne 'Stopped') { throw "Служба dementia не остановилась (состояние: $($service.Status)). $stopError" }
  }
} catch {
  Write-Log ([string]$_)
  Write-Status 'failed' 'Не удалось остановить службу для отката'
  exit 1
}
# reset --hard без проверки нельзя: при сбое восстановилась бы старая БД поверх НОВОГО кода
if ((Invoke-Git @('reset', '--hard', $oldRev)) -ne 0) {
  Ensure-Running
  Write-Status 'failed' 'Откат кода не удался (git reset). Обновите панель командой установки из PowerShell'
  exit 1
}

# БД — из резервной копии этого обновления: новая версия могла изменить схему
$backupStamp = ''
$backupName = ''
$backupDir = Join-Path $InstallDir 'data\backups'
foreach ($name in @('dementia.db', 'demension.db')) {
  foreach ($f in (Get-ChildItem $backupDir -Filter "$name.????????-??????" -ErrorAction SilentlyContinue)) {
    $stamp = $f.Name.Substring("$name.".Length)
    if ($stamp -match '^\d{8}-\d{6}$' -and $stamp -ge $StartStamp -and $stamp -ge $backupStamp) {
      $backupStamp = $stamp
      $backupName = $name
    }
  }
}
if ($backupStamp) {
  foreach ($n in @('dementia.db', 'demension.db')) {
    foreach ($suffix in @('', '-wal', '-shm')) {
      Remove-Item (Join-Path $InstallDir "data\$n$suffix") -Force -ErrorAction SilentlyContinue
    }
  }
  foreach ($suffix in @('', '-wal', '-shm')) {
    $src = Join-Path $backupDir "$backupName$suffix.$backupStamp"
    if (Test-Path $src) { Copy-Item $src (Join-Path $InstallDir "data\$backupName$suffix") -Force }
  }
  Write-Log "БД восстановлена из резервной копии $backupName.$backupStamp"
}

$rollbackOk = $false
$portableNodeDir = Join-Path $env:ProgramFiles 'Dementia Panel Runtime\nodejs'
if (Test-Path (Join-Path $portableNodeDir 'npm.cmd')) { $env:Path = "$portableNodeDir;$env:Path" }
$npmCmd = (Get-Command npm.cmd -ErrorAction SilentlyContinue).Source
if (-not $npmCmd) { $npmCmd = 'npm.cmd' }
Push-Location $InstallDir
try {
  & $npmCmd ci --prefix server 2>&1 | ForEach-Object { Write-Log ([string]$_) }
  $ok = ($LASTEXITCODE -eq 0)
  if ($ok) { & $npmCmd ci --prefix client 2>&1 | ForEach-Object { Write-Log ([string]$_) }; $ok = ($LASTEXITCODE -eq 0) }
  if ($ok) { & $npmCmd run build 2>&1 | ForEach-Object { Write-Log ([string]$_) }; $ok = ($LASTEXITCODE -eq 0) }
  if ($ok) {
    try { Start-Service dementia -ErrorAction Stop } catch { Write-Log $_.Exception.GetBaseException().Message }
    if (Test-PanelUp) { $rollbackOk = $true }
  }
} finally {
  Pop-Location -ErrorAction SilentlyContinue
}

if ($rollbackOk) {
  Write-Log "=== Откат выполнен: панель работает на $From"
  Write-Status 'rolled_back' "Обновление до $Target не удалось, панель возвращена на $From. Подробности в журнале"
  exit 1
}
Ensure-Running
Write-Log '=== Откат не удался'
Write-Status 'failed' 'Обновление и откат не удались. Обновите панель командой установки из PowerShell'
exit 1
