param(
  [Parameter(Mandatory)][string]$Panel,
  [Parameter(Mandatory)][ValidatePattern('^[0-9a-f]{64}$')][string]$Amd64,
  [Parameter(Mandatory)][ValidatePattern('^[0-9a-f]{64}$')][string]$Arm64
)
$ErrorActionPreference = 'Stop'
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
if (-not ([Security.Principal.WindowsPrincipal]$identity).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw 'Запустите PowerShell от имени администратора.'
}
if ($Panel -notmatch '^https://[a-z0-9.\[\]:-]+$') { throw 'Нужен HTTPS-адрес панели.' }
$name = 'velafall-agent'
if (Get-Service -Name $name -ErrorAction SilentlyContinue) { throw 'Служба velafall-agent уже установлена.' }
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
# До регистрации оставляем доступ только у администраторов и SYSTEM.
$acl = New-Object Security.AccessControl.DirectorySecurity
$acl.SetSecurityDescriptorSddlForm('D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)')
Set-Acl -LiteralPath $dir -AclObject $acl
$url = "$Panel/api/agent/binaries/windows-$($arch.ToLowerInvariant()).exe"
$client = New-Object Net.WebClient
try { $data = $client.DownloadData($url) } finally { $client.Dispose() }
$actual = [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($data)).Replace('-','')
if ($actual -ne $hash) { throw 'SHA-256 агента не совпадает.' }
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
$command = '"{0}" run --state-dir "{1}"' -f $exe, $dir
New-Service -Name $name -BinaryPathName $command -StartupType Disabled -DisplayName 'Velafall Agent' | Out-Null
try {
  & sc.exe config $name obj= 'NT AUTHORITY\LocalService'
  if ($LASTEXITCODE) { throw 'Не удалось настроить учётную запись службы.' }
  & sc.exe sidtype $name unrestricted
  if ($LASTEXITCODE) { throw 'Не удалось включить SID службы.' }
  & icacls.exe $dir /grant "NT SERVICE\${name}:(OI)(CI)RX"
  if ($LASTEXITCODE) { throw 'Не удалось разрешить службе чтение регистрации.' }
  Set-Service -Name $name -StartupType Automatic
} catch {
  & sc.exe delete $name
  throw
}
Start-Service -Name $name
Get-Service -Name $name
