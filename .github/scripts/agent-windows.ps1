# Disposable GitHub-hosted Windows runner only.
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:TEST_RUNNER_TYPE -ne 'github-hosted') { throw 'CI only' }
$dir = $env:RUNNER_TEMP
$binary = "$dir\test-agent.exe"
go build -ldflags '-X main.panelRelease=v0.3.46' -o $binary .
if ($LASTEXITCODE) { throw 'go build failed' }
$hash = (Get-FileHash $binary).Hash
$cert = New-SelfSignedCertificate -DnsName localhost -CertStoreLocation Cert:\LocalMachine\My
try {
  Export-PfxCertificate -Cert $cert -FilePath "$dir\agent.pfx" -Password (ConvertTo-SecureString fixture -AsPlainText -Force) | Out-Null
  Export-Certificate -Cert $cert -FilePath "$dir\agent.cer" | Out-Null
  Import-Certificate -FilePath "$dir\agent.cer" -CertStoreLocation Cert:\LocalMachine\Root | Out-Null
  $fixture = Start-Process node -PassThru -NoNewWindow -ArgumentList @(
    '..\.github\scripts\agent-fixture.mjs', "$dir\agent.pfx", $binary, "$dir\ready", "$dir\result"
  )
  for ($i=0; $i -lt 30 -and !(Test-Path "$dir\ready"); $i++) { Start-Sleep 1 }
  $port = Get-Content "$dir\ready"
  function Read-Host($Prompt, [switch]$AsSecureString) {
    if (!$AsSecureString) { throw 'Missing secure input' }
    ConvertTo-SecureString ('b' * 64) -AsPlainText -Force
  }
  & .\install.ps1 -Panel "https://localhost:$port" -Amd64 $hash -Arm64 $hash
  for ($i=0; $i -lt 30 -and !(Test-Path "$dir\result"); $i++) { Start-Sleep 1 }
  if (!(Test-Path "$dir\result")) { throw 'No authenticated Windows heartbeat' }
  # Run both commands exactly as sent through SSH, with a local process for transport.
  node ../.github/scripts/agent-upgrade.mjs "https://localhost:$port" $binary
  if ($LASTEXITCODE) { throw 'Windows SSH installer test failed' }
  # Existing registration must survive a one-time managed upgrade.
  function Read-Host($Prompt, [switch]$AsSecureString) { throw 'Upgrade requested another enrollment' }
  & .\install.ps1 -Panel "https://localhost:$port" -Amd64 $hash -Arm64 $hash -Plugins
  for ($i=0; $i -lt 80 -and !(Test-Path "$dir\result.sirena"); $i++) { Start-Sleep 1 }
  if (!(Test-Path "$dir\result.sirena")) { throw 'No authenticated Windows Sirena sample' }
  # Verify the only available privileged Defender actions without executing a scan.
  if (Test-Path "$env:ProgramW6432\Windows Defender\MpCmdRun.exe") {
    $expected = @{quick='-Scan -ScanType 1';full='-Scan -ScanType 2';signatures='-SignatureUpdate'}
    foreach ($action in $expected.Keys) {
      $task = Get-ScheduledTask -TaskName "Velafall-Sirena-$action" -ErrorAction Stop
      if ($task.Actions.Count -ne 1 -or $task.Actions[0].Arguments -ne $expected[$action] -or
          $task.Actions[0].Execute -ne "$env:ProgramW6432\Windows Defender\MpCmdRun.exe") { throw 'Unexpected Defender task' }
    }
  }
  Stop-Service velafall-agent
} finally {
  if ($fixture) { Stop-Process -Id $fixture.Id -ErrorAction SilentlyContinue }
  Remove-Item "Cert:\LocalMachine\Root\$($cert.Thumbprint)" -ErrorAction SilentlyContinue
  Remove-Item "Cert:\LocalMachine\My\$($cert.Thumbprint)"
}
