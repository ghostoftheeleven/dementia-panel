// Disposable Windows runner only. Replace SSH transport with local stdin.
import { spawnSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { windowsCommand, inspectWindows, windowsInstaller } from '../../server/src/services/agent-windows-installer.ts';

if (process.env.GITHUB_ACTIONS !== 'true' || process.env.TEST_RUNNER_TYPE !== 'github-hosted') throw Error('CI only');
const [origin, binary] = process.argv.slice(2);
if (!/^https:\/\/localhost:\d+$/.test(origin)) throw Error('Expected local fixture');
const dir = join(process.env.ProgramW6432,'Velafall Agent');
const digest = value => createHash('sha256').update(value).digest('hex');
const registration = () => readFileSync(join(dir,'agent.json'));
const before = digest(registration());
const run = async (command,{input,timeoutMs}) => {
  const [file,...args] = command.split(' ');
  const result = spawnSync(file,args,{input,encoding:'utf8',timeout:timeoutMs});
  if (result.status !== 0) throw Error('PowerShell failed with status '+result.status);
  return {code:0,stdout:result.stdout,stderr:''};
};
const check = await windowsCommand(run,inspectWindows(origin),20000);
if (check.stdout.trim() !== '42 '+digest(JSON.parse(registration()).secret)) throw Error('Registration check failed');
const hash = digest(readFileSync(binary));
const installer = windowsInstaller(origin,digest(readFileSync('install.ps1')),hash,hash,false,true);
await windowsCommand(run,installer,90000);
if (before !== digest(registration()) || !existsSync(join(dir,'update.request')) || existsSync(join(dir,'plugins.enabled'))) {
  throw Error('Expected unchanged registration and monitoring permissions with updates enabled');
}
