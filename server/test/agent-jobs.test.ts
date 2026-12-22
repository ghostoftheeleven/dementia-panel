import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { generate } from 'selfsigned';
import { WebSocket } from 'ws';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { db, initDatabase, setSetting } from '../src/db/index.js';
import { AgentJobs } from '../src/services/agent-jobs.js';
import { isExclusiveBusy, runExclusive } from '../src/services/provision-queue.js';
import { insertServer } from './helpers/db.js';

let origin: string;
let cert: string;
let server: ReturnType<typeof createServer>;
let serverId: number;
let target: string | null;
const secret = randomBytes(32).toString('hex');
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const resolve = (_hostId: number, _serverId: number, pluginId: string) => pluginId === 'test-plugin' ? target : null;
const enqueue = (action = 'restart') => AgentJobs.enqueue(1, serverId, 'test-plugin', action);
const latest = () => AgentJobs.list(1)[0];

beforeAll(async () => {
  initDatabase();
  const keys = await generate([{ name: 'commonName', value: '127.0.0.1' }], {
    keySize: 2048, algorithm: 'sha256', extensions: [{ name: 'subjectAltName', altNames: [{ type: 7, ip: '127.0.0.1' }] }],
  });
  cert = keys.cert;
  server = createServer({cert, key: keys.private});
  server.on('upgrade', AgentJobs.upgrade);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = 'https://127.0.0.1:' + (server.address() as AddressInfo).port;
  serverId = insertServer();
});

beforeEach(() => {
  target = 'container-a';
  db.exec('DELETE FROM agent_jobs; DELETE FROM hosts');
  db.prepare("INSERT INTO hosts(id,name,hostname,secret_hash,management_enabled) VALUES (1,'test','node',?,1)").run(hash(secret));
  db.prepare('UPDATE servers SET host_id=1 WHERE id=?').run(serverId);
  AgentJobs.init(resolve);
});

afterEach(() => {
  AgentJobs.close();
  setSetting('migration_state', null);
  vi.restoreAllMocks();
});
afterAll(() => server.close());

const frame = async (ws: WebSocket) => JSON.parse((await once(ws, 'message'))[0].toString());
async function open() {
  const ws = new WebSocket(origin.replace('https:', 'wss:') + '/api/agent/ws', {ca: cert});
  await once(ws, 'open');
  return ws;
}

async function connect(managed = true) {
  const ws = await open();
  ws.send(JSON.stringify({type: 'auth', token: secret, managed}));
  expect(await frame(ws)).toEqual({type: 'ready', hostId: 1});
  return ws;
}

it('сериализует действия с SSH и проверяет результат операции', async () => {
  const ws = await connect();
  expect(AgentJobs.connected(1)).toBe(true);
  await runExclusive(serverId, async () => {
    enqueue('stop');
    expect(latest().state).toBe('queued');
  });
  const first = await frame(ws);
  expect(first).toEqual({type:'job', id:latest().id, pluginId:'test-plugin', target, action:'stop', expiresAt:latest().expiresAt});
  expect(isExclusiveBusy(serverId)).toBe(true);
  const second = enqueue('start');
  expect(latest().state).toBe('queued');
  const next = frame(ws);
  ws.send(JSON.stringify({ type:'result', id:first.id, result:'running' }));
  expect((await next).id).toBe(second.id);
  expect(AgentJobs.list(1)[1].state).toBe('failed');
  ws.send(JSON.stringify({type:'result', id:second.id, result:'running'}));
  await vi.waitFor(() => expect(latest().state).toBe('succeeded'));
  expect(isExclusiveBusy(serverId)).toBe(false);
  expect(AgentJobs.list(2)).toEqual([]);
});

it('не принимает чужой токен, запрещает произвольные действия и отключает очередь без помощника', async () => {
  const stranger = await open();
  stranger.send(JSON.stringify({type:'auth',token:'f'.repeat(64),managed:true}));
  await once(stranger,'close');
  expect(AgentJobs.connected(1)).toBe(false);
  expect(() => enqueue('exec')).toThrow();
  expect(() => AgentJobs.enqueue(1,serverId,'other','stop')).toThrow();
  expect(() => AgentJobs.enqueue(1,serverId+1,'test-plugin','start')).toThrow();
  enqueue();
  await connect(false);
  expect(latest().state).toBe('cancelled');
  expect(AgentJobs.managed(1)).toBe(false);
  expect(() => enqueue()).toThrow();
});

it('после рестарта сверяет назначение, не повторяет отправленное задание и не запускает просроченные', async () => {
  enqueue();
  AgentJobs.close();
  target = 'container-b';
  AgentJobs.init(resolve);
  await connect();
  await vi.waitFor(() => expect(latest().state).toBe('cancelled'));
  AgentJobs.close();
  AgentJobs.init(resolve);
  const stale = enqueue();
  const uncertain = enqueue('stop');
  AgentJobs.close();
  db.prepare('UPDATE agent_jobs SET expires_at=1 WHERE id=?').run(stale.id);
  db.prepare("UPDATE agent_jobs SET state='running' WHERE id=?").run(uncertain.id);
  AgentJobs.init(resolve);
  expect(latest().state).toBe('unknown');
  await vi.waitFor(() => expect(AgentJobs.list(1)[1].state).toBe('expired'), {timeout: 2000});
});

it('при обрыве связи или подмене id не подтверждает задание и не выдаёт повтор', async () => {
  const ws = await connect();
  const sent = frame(ws);
  enqueue();
  await sent;
  ws.send(JSON.stringify({type:'result',id:'other',result:'running'}));
  await once(ws,'close');
  await vi.waitFor(() => expect(latest().state).toBe('unknown'));
  expect(AgentJobs.connected(1)).toBe(false);
  await connect();
  expect(latest().state).toBe('unknown');
});

it('останавливает выдачу при переносе и немедленно отзывает сеанс', async () => {
  const ws = await connect();
  setSetting('migration_state','migrated');
  expect(() => enqueue()).toThrow();
  setSetting('migration_state',null);
  const closed = once(ws,'close');
  db.exec("UPDATE hosts SET revoked_at='now'");
  AgentJobs.revoke(1);
  await closed;
  expect(AgentJobs.connected(1)).toBe(false);
  expect(() => enqueue()).toThrow();
});

it('сохраняет только ограниченную очередь и отменяет задания при отвязке', () => {
  expect(() => AgentJobs.enqueue(1,serverId,'test-plugin','restart','other')).toThrow();
  for (let i=0;i<20;i++) {
    target = 'container-' + i;
    AgentJobs.enqueue(1,serverId,'test-plugin','restart',target);
    expect(() => enqueue()).toThrow();
  }
  target = 'overflow';
  expect(() => enqueue()).toThrow();
  AgentJobs.cancel(1,serverId);
  expect(AgentJobs.list(1).every(row => row.state === 'cancelled')).toBe(true);
});

it('получает только проверенные локальные разрешения агента без SSH-привязки', async () => {
  const { agentServices, resolveAgentTarget } = await import('../src/services/agent-management.js');
  AgentJobs.close();
  AgentJobs.init(resolveAgentTarget);
  db.prepare("INSERT INTO installed_plugins(id,repo_id,version,manifest_json) VALUES ('test-plugin','official','1.0.0',?)")
    .run(JSON.stringify({id:'test-plugin',version:'1.0.0',kind:'runtime'}));
  db.exec('UPDATE servers SET host_id=NULL');
  const ws = await open();
  const approved = { pluginId: 'test-plugin', container: 'alpha' };
  ws.send(JSON.stringify({type:'auth',token:secret, managed:true,services:[approved, {...approved, pluginId:'missing'}]}));
  expect(await frame(ws)).toEqual({type:'ready',hostId:1});
  expect(agentServices(1)).toEqual([{...approved,name:'test-plugin',serverId:0,approved:true}]);
  expect(() => AgentJobs.enqueue(1,0,'test-plugin','start','other')).toThrow();
  const job = AgentJobs.enqueue(1,0,'test-plugin','start','alpha');
  expect(await frame(ws)).toMatchObject({id:job.id,target:'alpha'});
  ws.send(JSON.stringify({type:'result',id:job.id,result:'running'}));
  await vi.waitFor(() => expect(latest()).toMatchObject({id:job.id,serverId:0,state:'succeeded'}));
  db.exec("UPDATE installed_plugins SET enabled=0 WHERE id='test-plugin'");
  expect(() => AgentJobs.enqueue(1,0,'test-plugin','stop','alpha')).toThrow();
  AgentJobs.revoke(1);
});

it('не принимает произвольные имена и поля команд из инвентаря', async () => {
  const ws = await open();
  ws.send(JSON.stringify({type:'auth',token:secret,managed:true,services:[{pluginId:'other',container:'bad/name'}]}));
  await once(ws,'close');
  expect(AgentJobs.connected(1)).toBe(false);
});

it('передаёт конфигурацию только подключённому исполнителю, в БД остаётся лишь результат', async () => {
  const ws = await open();
  ws.send(JSON.stringify({type:'auth', token:secret, managed:true, pluginTasks:['test-plugin']}));
  await frame(ws);
  await expect(AgentJobs.task(1,serverId,'other','install',{},() => true)).rejects.toThrow();
  await expect(AgentJobs.task(1,serverId,'test-plugin','exec',{},() => true)).rejects.toThrow();
  const conf = 'secret-value'.repeat(3000);
  const input = frame(ws);
  const promise = runExclusive(serverId, () => AgentJobs.task(1,serverId,'test-plugin','sync',{conf},() => true));
  const req = await input;
  expect(req).toMatchObject({type:'pluginTask',operation:'sync',pluginId:'test-plugin',payload:{conf}});
  expect(latest()).toMatchObject({state:'running',id:req.id});
  ws.send(JSON.stringify({type:'pluginResult',id:req.id,code:0,stdout:conf,stderr:''}));
  expect(await promise).toEqual({code:0,stdout:conf,stderr:''});
  expect(latest()).toMatchObject({state:'succeeded',result:'ok'});
  expect(JSON.stringify(db.prepare('SELECT * FROM agent_jobs').all())).not.toContain('secret-value');
});

it('не повторяет установку после обрыва WSS и восстанавливает очередь без секретов', async () => {
  const ws = await open();
  ws.send(JSON.stringify({type:'auth', token:secret, managed:true, pluginTasks:['test-plugin']}));
  await frame(ws);
  const input = frame(ws);
  const promise = AgentJobs.task(1,serverId,'test-plugin','install',{},() => true);
  const req = await input;
  ws.terminate();
  await expect(promise).rejects.toThrow(/неизвестен/);
  expect(latest()).toMatchObject({id:req.id,state:'unknown'});
  AgentJobs.close();
  db.prepare("UPDATE agent_jobs SET state='queued' WHERE id=?").run(req.id);
  AgentJobs.init(resolve);
  expect(latest().state).toBe('cancelled');
});

it('показывает включённые плагины и проверяет цели docker-service при привязке без SSH', async () => {
  const { agentInventory, resolveAgentTarget } = await import('../src/services/agent-management.js');
  const { getServerCredentials } = await import('../src/services/server-credentials.js');
  const { SshService } = await import('../src/services/ssh.service.js');
  const credentials = getServerCredentials({id:serverId, agent_plugin_id:'amneziawg', host:'test', ssh_user:'root',
    ssh_port:22, ssh_key:null, ssh_password:null, host_key:null});
  await expect(SshService.executeCommand(credentials, 'true')).rejects.toThrow(/нужен SSH/);
  for (const id of ['privatebin', 'librespeed']) {
    const container = 'dementia-plg-' + id;
    db.prepare("INSERT INTO installed_plugins(id,repo_id,version,manifest_json) VALUES (?,'official','1.0.0',?)")
      .run(id, JSON.stringify({id,version:'1.0.0',kind:'docker-service',name:id}));
    expect(agentInventory(1).plugins).toContainEqual({pluginId:id,name:id});
    expect(resolveAgentTarget(1,serverId,id,container)).toBeNull();
    db.prepare('INSERT INTO server_plugin_instances(server_id,plugin_id,container_name) VALUES(?,?,?)').run(serverId,id,container);
    expect(resolveAgentTarget(1,serverId,id,container)).toBe(container);
    expect(agentInventory(1).services).toContainEqual({pluginId:id,container,name:id,serverId,approved:false});
    db.prepare('UPDATE installed_plugins SET enabled=0 WHERE id=?').run(id);
    expect(agentInventory(1).plugins).not.toContainEqual({pluginId:id,name:id});
    expect(resolveAgentTarget(1,serverId,id,container)).toBeNull();
  }
});
