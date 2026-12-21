import { createHash, randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import type { TLSSocket } from 'node:tls';
import { WebSocket, WebSocketServer } from 'ws';
import { db, transaction } from '../db/index.js';
import { HttpError } from '../utils/http.js';
import { trackActivity } from './activity.js';
import { LiveService } from './live.service.js';
import { MigrationService } from './migration.service.js';
import { isExclusiveBusy, runExclusive } from './provision-queue.js';

const actions = ['start', 'stop', 'restart', 'status'] as const;
const results = ['running', 'stopped', 'denied', 'failed', 'unknown'] as const;
export type AgentAction = typeof actions[number];
type Result = typeof results[number];
export interface AgentJob {
  id: string;
  hostId: number;
  serverId: number;
  pluginId: string;
  target: string;
  action: AgentAction;
  state: 'queued' | 'running' | 'succeeded' | 'failed' | 'unknown' | 'cancelled' | 'expired';
  result: Result | null;
  createdAt: number;
  expiresAt: number;
  finishedAt: number | null;
}

type Resolver = (hostId: number, serverId: number, pluginId: string, expectedTarget?: string) => string | null;
type Peer = {
  ws: WebSocket;
  hostId: number;
  hash: string;
  managed: boolean;
  pong: boolean;
  current?: { job: AgentJob; finish: (result: Result) => void };
};

const columns = 'id,host_id AS hostId,COALESCE(server_id,0) AS serverId,plugin_id AS pluginId,target,action,state,result,created_at AS createdAt,expires_at AS expiresAt,finished_at AS finishedAt';
const peers = new Map<number, Peer>();
const dispatching = new Set<number>();
const ttl = 120_000;
// Локальному исполнителю нужны до 45 с и резерв на передачу. Поздние задания не отправляем.
const sendWindow = 55_000;
let resolveTarget: Resolver | undefined;
let wss: WebSocketServer | undefined;
let timer: NodeJS.Timeout | undefined;
let lastPing = 0;
let recoveryPending = true;

function recover() {
  if (!recoveryPending || MigrationService.isBackgroundPaused()) return;
  db.prepare("UPDATE agent_jobs SET state='unknown',result='unknown',finished_at=? WHERE state='running'").run(Date.now());
  recoveryPending = false;
}
const notify = () => LiveService.notify(['servers']);

function targetFor(hostId: number, serverId: number, pluginId: string, expectedTarget?: string) {
  if (!resolveTarget || typeof pluginId !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(pluginId)) return null;
  const linked = db.prepare('SELECT 1 FROM servers WHERE id=? AND host_id=? AND remote_panel_id IS NULL').get(serverId, hostId);
  if (!linked && serverId !== 0) return null;
  const name = resolveTarget(hostId, serverId, pluginId, expectedTarget);
  if (expectedTarget !== undefined && expectedTarget !== name) return null;
  return name && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(name) ? name : null;
}

function authenticated(peer: Peer) {
  return peers.get(peer.hostId) === peer && peer.ws.readyState === WebSocket.OPEN &&
    !!db.prepare('SELECT 1 FROM hosts WHERE id=? AND secret_hash=? AND revoked_at IS NULL AND management_enabled=?')
      .get(peer.hostId, peer.hash, Number(peer.managed));
}

function finishJob(job: AgentJob, result: Result) {
  const success = (result === 'running' || result === 'stopped') &&
    (job.action === 'status' || (job.action === 'stop') === (result === 'stopped'));
  const state = result === 'unknown' ? 'unknown' : success ? 'succeeded' : 'failed';
  db.prepare("UPDATE agent_jobs SET state=?,result=?,finished_at=? WHERE id=? AND host_id=? AND state='running'")
    .run(state, result, Date.now(), job.id, job.hostId);
  notify();
}

function disconnect(peer: Peer) {
  if (peers.get(peer.hostId) !== peer) return;
  peers.delete(peer.hostId);
  peer.current?.finish('unknown');
  peer.ws.terminate();
  notify();
}

function cancelQueued(hostId: number, serverId?: number) {
  db.prepare("UPDATE agent_jobs SET state='cancelled',finished_at=? WHERE host_id=? AND state='queued' AND (? IS NULL OR server_id=?)")
    .run(Date.now(), hostId, serverId ?? null, serverId ?? null);
}

// Отметка running фиксируется ДО отправки. При обрыве связи или рестарте нет
// доказательства, что операция не выполнилась. Автоматический повтор запрещён.
async function dispatch(peer: Peer, job: AgentJob) {
  const { hostId, serverId, pluginId, target, action, id, expiresAt } = job;
  if (MigrationService.isBackgroundPaused() || !authenticated(peer)) return;
  if (!actions.includes(action) || targetFor(hostId, serverId, pluginId, target) !== target) {
    db.prepare("UPDATE agent_jobs SET state='cancelled',finished_at=? WHERE id=? AND state='queued'").run(Date.now(), id);
    notify();
    return;
  }
  if (!db.prepare("UPDATE agent_jobs SET state='running' WHERE id=? AND state='queued' AND expires_at>?")
    .run(id, Date.now() + sendWindow).changes) return;
  notify();
  await new Promise<void>(resolve => {
    const timeout = setTimeout(() => disconnect(peer), expiresAt - Date.now());
    peer.current = { job, finish: result => {
      clearTimeout(timeout);
      delete peer.current;
      try { finishJob(job, result); } finally { resolve(); }
    } };
    try {
      peer.ws.send(JSON.stringify({ type: 'job', id, pluginId, target, action, expiresAt }), err => {
        if (err) disconnect(peer);
      });
    } catch { disconnect(peer); }
  });
}

function pump(peer: Peer) {
  const { hostId } = peer;
  if (!peer.managed || dispatching.has(hostId) || MigrationService.isBackgroundPaused()) return;
  recover();
  const job = db.prepare(`SELECT ${columns} FROM agent_jobs WHERE host_id=? AND state='queued'
    AND NOT EXISTS (SELECT 1 FROM agent_jobs WHERE host_id=? AND state='unknown' AND expires_at>?)
    ORDER BY created_at,rowid LIMIT 1`).get(hostId, hostId, Date.now()) as unknown as AgentJob | undefined;
  if (!job) return;
  const lock = job.serverId || 'agent:' + hostId;
  if (isExclusiveBusy(lock)) return;
  dispatching.add(hostId);
  void trackActivity(() => runExclusive(lock, () => dispatch(peer, job)))
    .catch(() => disconnect(peer))
    .finally(() => dispatching.delete(hostId));
}

function tick() {
  const now = Date.now();
  const ping = now - lastPing >= 20_000;
  if (ping) lastPing = now;
  const paused = MigrationService.isBackgroundPaused();
  if (ping) {
    for (const peer of peers.values()) {
      if (!peer.pong || !authenticated(peer)) { disconnect(peer); continue; }
      peer.pong = false;
      peer.ws.ping();
    }
  }
  if (paused) return;
  recover();
  const waiting = db.prepare("SELECT DISTINCT host_id FROM agent_jobs WHERE state='queued'").all();
  if (!waiting.length) return;
  if (db.prepare("UPDATE agent_jobs SET state='expired',finished_at=? WHERE state='queued' AND expires_at<=?")
    .run(now, now + sendWindow).changes) notify();
  for (const row of waiting) {
    const peer = peers.get(Number(row.host_id));
    if (peer) pump(peer);
  }
}

function accept(ws: WebSocket) {
  let peer: Peer | undefined;
  const timeout = setTimeout(() => ws.terminate(), 10_000);
  ws.on('error', () => ws.terminate());
  ws.on('close', () => {
    clearTimeout(timeout);
    if (peer) disconnect(peer);
  });
  ws.on('pong', () => { if (peer) peer.pong = true; });
  ws.on('message', (raw, binary) => {
    try {
      if (binary) return ws.terminate();
      const msg = JSON.parse(raw.toString());
      if (!peer) {
        if (MigrationService.isBackgroundPaused() || msg.type !== 'auth' || typeof msg.token !== 'string' ||
            !/^[a-f0-9]{64}$/.test(msg.token) || typeof msg.managed !== 'boolean') return ws.terminate();
        const hash = createHash('sha256').update(msg.token).digest('hex');
        const host = db.prepare("SELECT id FROM hosts WHERE secret_hash=? AND revoked_at IS NULL AND kind='agent'").get(hash);
        if (!host || peers.has(Number(host.id))) return ws.terminate();
        const reported = msg.managed ? (msg.services ?? []) : [];
        if (!Array.isArray(reported) || reported.length > 48 || reported.some(entry =>
          typeof entry?.pluginId !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(entry.pluginId) ||
          typeof entry?.container !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(entry.container))) return ws.terminate();
        const approved = reported.map(({ pluginId, container }) => ({ pluginId, container }));
        const hostId = Number(host.id);
        clearTimeout(timeout);
        transaction(() => {
          db.prepare('UPDATE hosts SET management_enabled=?,approved_services=? WHERE id=?').run(Number(msg.managed), JSON.stringify(approved), hostId);
          if (!msg.managed) cancelQueued(hostId);
        });
        peer = { ws, hostId, hash, managed: msg.managed, pong: true };
        peers.set(hostId, peer);
        ws.send(JSON.stringify({ type: 'ready', hostId }));
        notify();
        pump(peer);
        return;
      }
      const current = peer.current;
      if (!authenticated(peer) || !current || msg.type !== 'result' || msg.id !== current.job.id ||
          !results.includes(msg.result) || Date.now() >= current.job.expiresAt) return ws.terminate();
      current.finish(msg.result);
    } catch { ws.terminate(); }
  });
}

export class AgentJobs {
  static init(resolver: Resolver) {
    if (wss) throw new Error('Очередь агента уже запущена');
    resolveTarget = resolver;
    recoveryPending = true;
    recover();
    wss = new WebSocketServer({ noServer: true, maxPayload: 16384, perMessageDeflate: false });
    wss.on('error', () => console.error('[Agent] Ошибка канала управления'));
    lastPing = Date.now();
    timer = setInterval(() => {
      try { tick(); } catch { console.error('[Agent] Ошибка очереди заданий'); }
    }, 1000);
    timer.unref();
  }

  static upgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
    if (!wss || req.url !== '/api/agent/ws' || !(socket as TLSSocket).encrypted ||
        wss.clients.size - peers.size >= 50) return socket.destroy();
    wss.handleUpgrade(req, socket, head, accept);
  }

  static connected(hostId: number) {
    const peer = peers.get(hostId);
    return !!peer && authenticated(peer);
  }

  static managed(hostId: number) {
    return !!db.prepare('SELECT 1 FROM hosts WHERE id=? AND revoked_at IS NULL AND management_enabled=1').get(hostId);
  }

  static enqueue(hostId: number, serverId: number, pluginId: string, action: unknown, expectedTarget?: string): AgentJob {
    if (!actions.includes(action as AgentAction)) throw new HttpError(400, 'Неизвестное действие агента');
    if (MigrationService.isBackgroundPaused()) throw new HttpError(423, 'Панель переносится');
    if (!AgentJobs.managed(hostId)) throw new HttpError(409, 'Управление на машине не включено');
    const target = targetFor(hostId, serverId, pluginId, expectedTarget);
    if (!target) throw new HttpError(409, 'Нет доступной службы плагина на этой машине');
    const now = Date.now();
    const job: AgentJob = { id: randomUUID(), hostId, serverId, pluginId, target, action: action as AgentAction,
      state: 'queued', result: null, createdAt: now, expiresAt: now + ttl, finishedAt: null };
    transaction(() => {
      if (db.prepare("SELECT 1 FROM agent_jobs WHERE host_id=? AND target=? AND action=? AND state IN ('queued','running')")
        .get(hostId, target, job.action)) throw new HttpError(409, 'Такое задание уже выполняется или ожидает отправки');
      if (db.prepare("SELECT 1 FROM agent_jobs WHERE host_id=? AND state IN ('queued','running') LIMIT 1 OFFSET 19").get(hostId)) {
        throw new HttpError(429, 'Очередь агента заполнена');
      }
      db.prepare(`DELETE FROM agent_jobs WHERE id IN (SELECT id FROM agent_jobs WHERE host_id=? AND finished_at IS NOT NULL
        ORDER BY finished_at DESC,rowid DESC LIMIT -1 OFFSET 80)`).run(hostId);
      db.prepare(`INSERT INTO agent_jobs (id,host_id,server_id,plugin_id,target,action,state,created_at,expires_at)
        VALUES (?,?,?,?,?,?,'queued',?,?)`).run(job.id, hostId, serverId || null, pluginId, target, job.action, now, job.expiresAt);
    });
    const peer = peers.get(hostId);
    if (peer) pump(peer);
    return job;
  }

  static list(hostId: number): AgentJob[] {
    return db.prepare(`SELECT ${columns} FROM agent_jobs WHERE host_id=? ORDER BY created_at DESC,rowid DESC LIMIT 100`)
      .all(hostId) as unknown as AgentJob[];
  }

  static cancel(hostId: number, serverId: number) {
    cancelQueued(hostId, serverId);
    const peer = peers.get(hostId);
    if (peer?.current?.job.serverId === serverId) disconnect(peer);
  }

  static revoke(hostId: number) {
    cancelQueued(hostId);
    const peer = peers.get(hostId);
    if (peer) disconnect(peer);
  }

  static close() {
    clearInterval(timer);
    for (const peer of peers.values()) disconnect(peer);
    for (const ws of wss?.clients ?? []) ws.terminate();
    wss?.close();
    wss = undefined;
    resolveTarget = undefined;
  }
}
