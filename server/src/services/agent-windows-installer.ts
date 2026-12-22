import type { SshExecFn } from './ssh.service.js';

export function windowsCommand(exec: SshExecFn, script: string, timeoutMs: number) {
  // One non-interactive statement on stdin works with cmd and PowerShell SSH shells.
  return exec('powershell.exe -NoProfile -NonInteractive -Command -', {
    input: "try { $ErrorActionPreference='Stop'; " + script + " } catch { exit 1 }; exit 0\r\n",
    timeoutMs, maxOutputBytes: 65536,
  });
}

export function inspectWindows(origin: string) {
  return [
    "$dir=Join-Path $env:ProgramW6432 'Velafall Agent'",
    "$registration=Join-Path $dir 'agent.json'",
    "if (((Get-Item -LiteralPath $dir).Attributes -band [IO.FileAttributes]::ReparsePoint) -or ((Get-Item -LiteralPath $registration).Attributes -band [IO.FileAttributes]::ReparsePoint)) { exit 1 }",
    "$state=[IO.File]::ReadAllText($registration) | ConvertFrom-Json",
    `if ($state.panel -cne '${origin}') { exit 42 }`,
    "$digest=[Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes($state.secret))",
    "[Console]::WriteLine(('{0} {1}' -f $state.id,[BitConverter]::ToString($digest).Replace('-','').ToLowerInvariant()))",
  ].join('; ');
}

export function windowsInstaller(origin: string, script: string, amd64: string, arm64: string, plugins: boolean, updates: boolean) {
  return [
    "& { $ErrorActionPreference='Stop'",
    "$client=New-Object Net.WebClient",
    `try { $bytes=$client.DownloadData('${origin}/api/agent/install.ps1') } finally { $client.Dispose() }`,
    "$hash=[BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($bytes)).Replace('-','')",
    `if ($hash -ne '${script}') { throw 'SHA-256 mismatch' }`,
    `& ([scriptblock]::Create([Text.Encoding]::UTF8.GetString($bytes).TrimStart([char]0xfeff))) -Panel '${origin}' -Amd64 '${amd64}' -Arm64 '${arm64}'${plugins ? ' -Plugins' : updates ? ' -Updates' : ''} }`,
  ].join('; ');
}
