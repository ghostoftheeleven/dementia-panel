import { createHash, randomBytes } from 'node:crypto';
import type { Application } from 'express';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { db, initDatabase } from '../src/db/index.js';
import { AgentJobs } from '../src/services/agent-jobs.js';
import { enrollAgent } from '../src/services/agents.service.js';
import { PluginRuntime } from '../src/services/plugin-runtime.service.js';
import { SshService, type SshExecFn } from '../src/services/ssh.service.js';
import { insertServer, getServer } from './helpers/db.js';
import { createAdminApi, type TestEnv } from './helpers/api.js';
import { startTestServer } from './test-app.js';

vi.mock('../src/services/agent-assets.js', () => ({
  AGENT_DIST: process.env.VELAFALL_DATA_DIR!, ensureAgentAssets: async () => {},
}));

let env: TestEnv;
let api: ReturnType<typeof createAdminApi>['api'];
const tls = {'X-Forwarded-Proto':'https'};
const panelUrl = 'https://panel.example.org';
const path = (id: number) => '/api/hosts/convert/' + id;
const start = (id: number) => api(path(id),'POST',{panelUrl},tls);
const status = async (id: number) => (await api(path(id),'GET',undefined,tls)).body;
const ok = (stdout = '') => ({code:0,stdout,stderr:''});
const secret = () => randomBytes(32).toString('hex');
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const mockShell = (exec: SshExecFn) => vi.spyOn(SshService,'withConnection').mockImplementation((_c,fn) => fn(exec));

beforeAll(async () => {
  initDatabase();
  env = await startTestServer();
  (env.server.listeners('request')[0] as Application).set('trust proxy','loopback');
  api = createAdminApi(env,'conversion').api;
  const { writeFileSync } = await import('node:fs');
  const { agentFiles } = await import('../src/services/agents.service.js');
  writeFileSync(agentFiles.amd64,'linux-test');
  writeFileSync(agentFiles.arm64,'linux-test-arm');
  for (const id of ['amneziawg','vless-reality']) {
    db.prepare("INSERT INTO installed_plugins(id,repo_id,version,manifest_json) VALUES (?,'official','1.0.0',?)")
      .run(id, JSON.stringify({id,version:'1.0.0',kind:'runtime'}));
  }
});
afterEach(() => vi.restoreAllMocks());
afterAll(async () => env.close());

it('требует сеанс администратора, HTTPS, локальный сервер, SSH и корректный адрес', async () => {
  const id = insertServer();
  const ssh = mockShell(async () => ok());
  expect((await api(path(id),'POST',{panelUrl})).status).toBe(403);
  expect((await api(path(id),'POST',{panelUrl},{...tls,Authorization:''})).status).toBe(401);
  expect((await api(path(id),'POST',{panelUrl:'https://panel.example.org/;echo'},tls)).status).toBe(400);
  expect((await start(insertServer({sshPassword:null}))).status).toBe(409);
  expect((await start(999999)).status).toBe(404);
  expect((await start(id)).status).toBe(409);
  expect(ssh).not.toHaveBeenCalled();
});

for (const [protocol,pluginId] of [['awg','amneziawg'],['vless','vless-reality']]) {
  it('переводит ' + protocol + ' только после подтверждения исполнителя и сохраняет ключи', async () => {
    const id = insertServer({sshUser:'deploy'});
    db.prepare('UPDATE servers SET protocol=? WHERE id=?').run(protocol,id);
    const before = getServer(id);
    vi.spyOn(PluginRuntime,'agentProtocol').mockImplementation(key => key === pluginId ? protocol : undefined);
    vi.spyOn(AgentJobs,'connected').mockReturnValue(true);
    vi.spyOn(AgentJobs,'managed').mockReturnValue(true);
    const supports = vi.spyOn(AgentJobs,'supports').mockReturnValue(false);
    const commands: string[] = [];
    let token = '';
    let hostId = 0;
    const ssh = mockShell(async (command,options) => {
      commands.push(command);
      if (command.includes('agent.json')) return ok('new\n');
      if (command.includes('--token-stdin')) {
        token = (typeof options === 'object' && options.input || '').trim();
        hostId = enrollAgent({token,secret:secret(),hostname:'test'}).id;
      }
      return ok();
    });
    expect((await start(id)).status).toBe(202);
    await vi.waitFor(() => expect(commands.some(cmd => cmd.includes('enable-plugin'))).toBe(true));
    expect((await start(id)).status).toBe(409);
    expect((await status(id)).state).toBe('running');
    expect(getServer(id)).toEqual(before);
    expect(token).toMatch(/^[a-f0-9]{64}$/);
    expect(commands.join(' ')).not.toContain(token);
    expect(commands.join(' ')).toContain('--management');
    expect(commands.at(-1)).toContain('sudo -n /usr/local/bin/velafall-agent-helper enable-plugin');
    expect(commands.at(-1)).toContain(pluginId);
    supports.mockReturnValue(true);
    await vi.waitFor(async () => expect((await status(id)).state).toBe('succeeded'), {timeout:3000});
    expect(getServer(id)).toEqual({...before,host_id:hostId,agent_plugin_id:pluginId});
    expect((await api('/api/servers/'+id)).body.agent_managed).toBe(true);
    expect((await start(id)).status).toBe(409);
    expect(ssh).toHaveBeenCalledTimes(1);
    expect(db.prepare('SELECT * FROM agent_invitations WHERE token_hash=?').get(hash(token))).toBeUndefined();
  });
}

it('после сбоя переиспользует регистрацию той же машины, не раскрывает вывод и не создаёт дубликат', async () => {
  const id = insertServer({status:'uninstalled',deployedPort:null});
  const before = getServer(id);
  const key = secret();
  let hostId = 0;
  let registered = 0;
  const connected = vi.spyOn(AgentJobs,'connected').mockReturnValue(false);
  vi.spyOn(AgentJobs,'managed').mockReturnValue(true);
  mockShell(async (command,options) => {
    if (command.includes('agent.json')) return ok(hostId ? hostId + ' ' + hash(key) : 'new');
    if (command.includes('--token-stdin')) {
      registered++;
      hostId = enrollAgent({token:(typeof options === 'object' && options.input || '').trim(),secret:key,hostname:'test'}).id;
      return ok();
    }
    return {code:1,stdout:key,stderr:key};
  });
  await start(id);
  await vi.waitFor(async () => expect((await status(id)).state).toBe('failed'));
  expect(JSON.stringify(await status(id))).not.toContain(key);
  expect(getServer(id)).toEqual(before);
  db.prepare('UPDATE hosts SET management_enabled=1 WHERE id=?').run(hostId);
  connected.mockReturnValue(true);
  expect((await start(id)).status).toBe(202);
  await vi.waitFor(async () => expect((await status(id)).state).toBe('succeeded'));
  expect(getServer(id)).toEqual({...before,host_id:hostId});
  expect(registered).toBe(1);
});

it('не принимает чужую регистрацию с совпадающим идентификатором', async () => {
  const id = insertServer({status:'uninstalled',deployedPort:null});
  const before = getServer(id);
  const exec = vi.fn(async () => ok('1 ' + secret()));
  mockShell(exec);
  expect((await start(id)).status).toBe(202);
  await vi.waitFor(async () => expect((await status(id)).state).toBe('failed'));
  expect(getServer(id)).toEqual(before);
  expect(exec).toHaveBeenCalledTimes(1);
});
