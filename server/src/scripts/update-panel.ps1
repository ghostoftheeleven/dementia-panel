# Обновление панели из интерфейса на Windows (docs/releases.md, docs/windows.md). Запускается панелью через запланированную
# задачу VelafallPanelUpdate отдельно от службы: install.ps1 останавливает velafall, и процесс обновления не должен
# остановиться вместе с ней.
#
#   update-panel.ps1 КАТАЛОГ_ПАНЕЛИ КАТАЛОГ_СОСТОЯНИЯ ВЕРСИЯ ТЕКУЩАЯ_ВЕРСИЯ
#
# Контракт совпадает с update-panel.sh: тег релиза, install.ps1 из него, проверенная резервная копия БД,
# прежние dist/node_modules для offline-отката, состояние — КАТАЛОГ_СОСТОЯНИЯ\status.json, журнал — update.log там же
# (UTF-8 без BOM в обоих файлах).
$ErrorActionPreference = 'Continue'
try { [Console]::OutputEncoding = New-Object Text.UTF8Encoding $false } catch {}
$env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + $env:Path

$InstallDir = $args[0]
$StateDir = $args[1]
$Target = $args[2]

# Каталог данных панели: VELAFALL_DATA_DIR (или прежнее DEMENSION_DATA_DIR) из server\.env, как читает server/src/config.ts.
# Относительный путь считается от каталога панели; по умолчанию data рядом с server.
function Get-PanelDataDir {
  $dir = Join-Path $InstallDir 'data'
  $envFile = Join-Path $InstallDir 'server\.env'
  if (Test-Path -LiteralPath $envFile) {
    $best = 0
    foreach ($line in (Get-Content -LiteralPath $envFile -Encoding UTF8)) {
      if ($line -match '^\s*(export\s+)?(VELAFALL|DEMENTIA|DEMENSION)_DATA_DIR\s*=\s*(.*?)\s*$') {
        $rank = @{ VELAFALL=3; DEMENTIA=2; DEMENSION=1 }[$Matches[2]]
        if ($rank -lt $best) { continue }
        $best = $rank
        $dir = Join-Path $InstallDir 'data'
        $value = $Matches[3].Trim().Trim('"').Trim("'")
        if ($value) {
          if ($value -match '^([A-Za-z]:[\\/]|\\\\|/)') { $dir = $value } else { $dir = Join-Path $InstallDir $value }
        }
      }
    }
  }
  return $dir
}
$DataDir = Get-PanelDataDir
$From = $args[3]

$StatusFile = Join-Path $StateDir 'status.json'
$LogFile = Join-Path $StateDir 'update.log'
$StartedAt = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
$VersionRe = '^v\d{1,4}\.\d{1,4}\.\d{1,6}$'
$RuntimeBackupDir = Join-Path $DataDir 'update-runtime'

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
    $service = Get-Service velafall -ErrorAction SilentlyContinue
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
  if ((Get-Service velafall -ErrorAction SilentlyContinue).Status -ne 'Running') {
    try { Start-Service velafall -ErrorAction Stop } catch {}
  }
}

# Снимок прежней работающей сборки, который install.ps1 делает до npm ci/сборки. Благодаря ему откат не зависит
# от сети: npm ci в момент отката мог бы повторить ту же ошибку, из-за которой обновление уже не установилось.
function Test-RuntimeBackupComplete {
  if (-not (Test-Path (Join-Path $RuntimeBackupDir 'complete') -PathType Leaf)) { return $false }
  if (-not (Test-Path (Join-Path $RuntimeBackupDir 'server-dist\index.js') -PathType Leaf)) { return $false }
  if (-not (Test-Path (Join-Path $RuntimeBackupDir 'client-dist\index.html') -PathType Leaf)) { return $false }
  $modulesDir = Join-Path $RuntimeBackupDir 'server-node_modules'
  if (-not (Test-Path $modulesDir -PathType Container)) { return $false }
  return (@(Get-ChildItem -LiteralPath $modulesDir -Force -ErrorAction SilentlyContinue | Select-Object -First 1).Count -gt 0)
}

function Copy-DirectoryTree($source, $destination) { # robocopy содержимого каталога; коды 0-7 — успех/мелкие расхождения копирования
  if (-not (Test-Path -LiteralPath $source -PathType Container)) { throw "Нет каталога $source" }
  $rc = Start-Process robocopy.exe -ArgumentList "`"$source`"", "`"$destination`"", '/E', '/XJ', '/NFL', '/NDL', '/NJH', '/NJS' -Wait -PassThru
  if ($rc.ExitCode -ge 8) { throw "Копирование $source не удалось (robocopy, код $($rc.ExitCode))" }
}

function Copy-TreeVerified($source, $destination) { # сначала полная копия рядом, затем замена; прежнее дерево — в карантине до успеха
  $tmp = "$destination.restore-new"
  $old = "$destination.restore-old"
  Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath $old -Recurse -Force -ErrorAction SilentlyContinue
  try {
    Copy-DirectoryTree $source $tmp
    if (Test-Path -LiteralPath $destination) { Move-Item -LiteralPath $destination -Destination $old -ErrorAction Stop }
    Move-Item -LiteralPath $tmp -Destination $destination -ErrorAction Stop
    Remove-Item -LiteralPath $old -Recurse -Force -ErrorAction SilentlyContinue
    return $true
  } catch {
    if ((-not (Test-Path -LiteralPath $destination)) -and (Test-Path -LiteralPath $old)) {
      try { Move-Item -LiteralPath $old -Destination $destination -ErrorAction Stop } catch {}
    }
    Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
    return $false
  }
}

function Restore-RuntimeBackup {
  if (-not (Test-RuntimeBackupComplete)) { return $false }
  if (-not (Copy-TreeVerified (Join-Path $RuntimeBackupDir 'server-dist') (Join-Path $InstallDir 'server\dist'))) { return $false }
  if (-not (Copy-TreeVerified (Join-Path $RuntimeBackupDir 'client-dist') (Join-Path $InstallDir 'client\dist'))) { return $false }
  if (-not (Copy-TreeVerified (Join-Path $RuntimeBackupDir 'server-node_modules') (Join-Path $InstallDir 'server\node_modules'))) { return $false }
  return $true
}

function Get-DbBackupEntries($name, $stamp) { # строгий разбор манифеста; возвращает массив одним объектом или $null
  $manifest = Join-Path (Join-Path $DataDir 'backups') "$name.$stamp.complete"
  if (-not (Test-Path -LiteralPath $manifest -PathType Leaf)) { return $null }
  try {
    $lines = [IO.File]::ReadAllLines($manifest)
    if ($lines.Count -lt 2 -or $lines[0] -ne 'dementia-db-backup-v1') { return $null }
    $entries = @()
    $seenMain = $false
    for ($i = 1; $i -lt $lines.Count; $i++) {
      $line = $lines[$i]
      if ([string]::IsNullOrWhiteSpace($line)) { continue }
      $parts = $line -split '\s+'
      if ($parts.Count -ne 3) { return $null }
      $file = $parts[0]
      $suffix = ''
      if ($file -eq "$name-wal.$stamp") { $suffix = '-wal' }
      elseif ($file -eq "$name-shm.$stamp") { $suffix = '-shm' }
      elseif ($file -ne "$name.$stamp") { return $null }
      if ($parts[2] -notmatch '^[0-9a-f]{64}$') { return $null }
      $size = [int64]$parts[1]
      if ($file -eq "$name.$stamp") {
        if ($size -le 0) { return $null }
        $seenMain = $true
      }
      $entries += [pscustomobject]@{
        File = $file
        Size = $size
        Hash = $parts[2]
        BackupPath = Join-Path (Join-Path $DataDir 'backups') $file
        Suffix = $suffix
      }
    }
    if (-not $seenMain) { return $null }
    Write-Output -NoEnumerate $entries
  } catch {
    return $null
  }
}

function Test-DbBackup($name, $stamp) { # файлы, размеры и SHA-256 из манифеста
  $entries = Get-DbBackupEntries $name $stamp
  if ($null -eq $entries) { return $false }
  foreach ($entry in $entries) {
    if (-not (Test-Path -LiteralPath $entry.BackupPath -PathType Leaf)) { return $false }
    $item = Get-Item -LiteralPath $entry.BackupPath -ErrorAction SilentlyContinue
    if ($null -eq $item -or $item.Length -ne $entry.Size) { return $false }
    $actualHash = (Get-FileHash -LiteralPath $entry.BackupPath -Algorithm SHA256).Hash.ToLower()
    if ($actualHash -ne $entry.Hash) { return $false }
  }
  return $true
}

function Move-QuarantinedDbBack($dataDir, $quarantined) { # лучшее усилие после ошибки: оригиналы всё ещё лежат в карантине
  foreach ($item in $quarantined) {
    try {
      $target = Join-Path $dataDir $item.Name
      if (Test-Path -LiteralPath $target) { Remove-Item -LiteralPath $target -Force -ErrorAction Stop }
      [IO.File]::Move($item.QuarantinePath, $target)
    } catch {}
  }
}

function Restore-DbBackup($name, $stamp) { # проверка и постановка копии без удаления живой БД заранее
  if (-not (Test-DbBackup $name $stamp)) { return $false }
  $entries = Get-DbBackupEntries $name $stamp
  if ($null -eq $entries) { return $false }
  $dataDir = $DataDir
  $stage = Join-Path $dataDir ".db-restore-new-$PID"
  $live = Join-Path $dataDir ".db-restore-live-$PID"
  Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath $live -Recurse -Force -ErrorAction SilentlyContinue
  New-Item -ItemType Directory -Path $stage -Force | Out-Null
  New-Item -ItemType Directory -Path $live -Force | Out-Null

  try {
    # Все части копируются во временный каталог и проверяются по SHA-256 до того,
    # как будет тронута хотя бы одна живая часть БД.
    foreach ($entry in $entries) {
      $staged = Join-Path $stage $entry.File
      [IO.File]::Copy($entry.BackupPath, $staged, $true)
      $stagedItem = Get-Item -LiteralPath $staged -ErrorAction Stop
      $stagedHash = (Get-FileHash -LiteralPath $staged -Algorithm SHA256).Hash.ToLower()
      if ($stagedItem.Length -ne $entry.Size -or $stagedHash -ne $entry.Hash) { throw "Проверка копии $($entry.File) не прошла" }
    }

    # Живые файлы не удаляются, а перемещаются в карантин: даже сбой на середине замены не оставляет нас без БД.
    $quarantined = @()
    foreach ($dbFile in @('velafall.db', 'dementia.db', 'demension.db')) {
      foreach ($suffix in @('', '-wal', '-shm')) {
        $fileName = "$dbFile$suffix"
        $source = Join-Path $dataDir $fileName
        if (Test-Path -LiteralPath $source) {
          $quarantinePath = Join-Path $live $fileName
          [IO.File]::Move($source, $quarantinePath)
          $quarantined += [pscustomobject]@{ Name = $fileName; QuarantinePath = $quarantinePath }
        }
      }
    }
  } catch {
    Move-QuarantinedDbBack $dataDir $quarantined
    Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $live -Recurse -Force -ErrorAction SilentlyContinue
    return $false
  }

  try {
    foreach ($entry in $entries) {
      $target = Join-Path $dataDir "$name$($entry.Suffix)"
      [IO.File]::Move((Join-Path $stage $entry.File), $target)
      $targetHash = (Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash.ToLower()
      if ($targetHash -ne $entry.Hash) { throw "Проверка установленной копии $($entry.File) не прошла" }
    }
  } catch {
    # После начала замены сначала убираем новые части этой БД, затем возвращаем оригиналы из карантина.
    foreach ($suffix in @('', '-wal', '-shm')) {
      Remove-Item -LiteralPath (Join-Path $dataDir "$name$suffix") -Force -ErrorAction SilentlyContinue
    }
    Move-QuarantinedDbBack $dataDir $quarantined
    Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $live -Recurse -Force -ErrorAction SilentlyContinue
    return $false
  }

  Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath $live -Recurse -Force -ErrorAction SilentlyContinue
  return $true
}

$oldRev = ''
$oldRevOut = & $GitExe '-c' "safe.directory=$($InstallDir -replace '\\','/')" '-C' $InstallDir rev-parse HEAD 2>$null
if ($LASTEXITCODE -eq 0) { $oldRev = ($oldRevOut | Select-Object -First 1) }
if (-not $oldRev) {
  Write-Status 'failed' 'Каталог панели не является клоном git: обновите панель командой установки из PowerShell'
  exit 1
}

$dbPresentBefore = $false
foreach ($name in @('velafall.db', 'dementia.db', 'demension.db')) {
  if (Test-Path (Join-Path $DataDir $name) -PathType Leaf) { $dbPresentBefore = $true }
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
$env:VELAFALL_UPDATE_MANAGED = '1'
$previousInstallDir = $env:VELAFALL_INSTALL_DIR
$env:VELAFALL_INSTALL_DIR = $InstallDir
try {
  Push-Location $InstallDir
  $psExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
  & $psExe -NoProfile -ExecutionPolicy Bypass -File $installPs1 2>&1 | ForEach-Object { Write-Log ([string]$_) }
  $rc = $LASTEXITCODE
} finally {
  Pop-Location -ErrorAction SilentlyContinue
  Remove-Item Env:PANEL_UPDATE_REF -ErrorAction SilentlyContinue
  Remove-Item Env:PANEL_NONINTERACTIVE -ErrorAction SilentlyContinue
  Remove-Item Env:VELAFALL_UPDATE_MANAGED -ErrorAction SilentlyContinue
  $env:VELAFALL_INSTALL_DIR = $previousInstallDir
}
Remove-Item $installPs1 -Force -ErrorAction SilentlyContinue

if ($rc -eq 0 -and (Test-PanelUp)) {
  Remove-Item -LiteralPath $RuntimeBackupDir -Recurse -Force -ErrorAction SilentlyContinue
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
  $service = Get-Service velafall -ErrorAction SilentlyContinue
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
    if ($service.Status -ne 'Stopped') { throw "Служба velafall не остановилась (состояние: $($service.Status)). $stopError" }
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

# БД — из резервной копии этого обновления: новая версия могла изменить схему.
# Выбираются только наборы с полным манифестом и совпадающими SHA-256: основной файл без своего WAL — не резервная копия.
$backupStamp = ''
$backupName = ''
$backupDir = Join-Path $DataDir 'backups'
foreach ($name in @('velafall.db', 'dementia.db', 'demension.db')) {
  foreach ($f in (Get-ChildItem $backupDir -Filter "$name.????????-??????" -ErrorAction SilentlyContinue)) {
    $stamp = $f.Name.Substring("$name.".Length)
    if ($stamp -match '^\d{8}-\d{6}$' -and $stamp -ge $StartStamp -and $stamp -ge $backupStamp -and (Test-DbBackup $name $stamp)) {
      $backupStamp = $stamp
      $backupName = $name
    }
  }
}

$dbRestored = $false
if (-not $dbPresentBefore) {
  $dbRestored = $true
} elseif ($backupStamp) {
  if (Restore-DbBackup $backupName $backupStamp) {
    $dbRestored = $true
    Write-Log "БД восстановлена из проверенной резервной копии $backupName.$backupStamp"
  } else {
    Write-Log "Не удалось проверить или поставить резервную копию $backupName.$backupStamp; живая БД сохранена без замены"
  }
} else {
  Write-Log 'Полная проверенная резервная копия БД этого обновления не найдена; живая БД сохранена без замены'
}

$rollbackBuildOk = $false
if (Restore-RuntimeBackup) {
  Write-Log 'Прежние dist и production-зависимости восстановлены из снимка без обращения в сеть'
  $rollbackBuildOk = $true
} else {
  Write-Log 'Снимок прежней сборки недоступен — пересобираю прежнюю версию'
  $portableNodeDir = Join-Path $env:ProgramFiles 'Velafall Panel Runtime\nodejs'
  if (Test-Path (Join-Path $portableNodeDir 'npm.cmd')) { $env:Path = "$portableNodeDir;$env:Path" }
  $npmCmd = (Get-Command npm.cmd -ErrorAction SilentlyContinue).Source
  if (-not $npmCmd) { $npmCmd = 'npm.cmd' }
  Push-Location $InstallDir
  try {
    & $npmCmd ci --prefix server 2>&1 | ForEach-Object { Write-Log ([string]$_) }
    $ok = ($LASTEXITCODE -eq 0)
    if ($ok) { & $npmCmd ci --prefix client 2>&1 | ForEach-Object { Write-Log ([string]$_) }; $ok = ($LASTEXITCODE -eq 0) }
    if ($ok) { & $npmCmd run build 2>&1 | ForEach-Object { Write-Log ([string]$_) }; $ok = ($LASTEXITCODE -eq 0) }
    if ($ok) { $rollbackBuildOk = $true }
  } finally {
    Pop-Location -ErrorAction SilentlyContinue
  }
}

$rollbackOk = $false
if ($rollbackBuildOk -and $dbRestored) {
  try { Start-Service velafall -ErrorAction Stop } catch { Write-Log $_.Exception.GetBaseException().Message }
  if (Test-PanelUp) { $rollbackOk = $true }
}

if ($rollbackOk) {
  Remove-Item -LiteralPath $RuntimeBackupDir -Recurse -Force -ErrorAction SilentlyContinue
  Write-Log "=== Откат выполнен: панель работает на $From"
  Write-Status 'rolled_back' "Обновление до $Target не удалось, панель возвращена на $From. Подробности в журнале"
  exit 1
}
Ensure-Running
Write-Log '=== Откат не удался'
Write-Status 'failed' 'Обновление и откат не удались. Обновите панель командой установки из PowerShell'
exit 1
