import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db } from '../db/index.js';
import type { ServerRow } from '../db/types.js';
import { HttpError } from '../utils/http.js';
import { formatEndpointHost, isValidHost, shellQuote } from '../utils/net.js';
import { EventService } from './event.service.js';
import { LiveService } from './live.service.js';
import { MigrationService } from './migration.service.js';
import { ProvisionService } from './provision.service.js';
import { runExclusive } from './provision-queue.js';
import { SshService } from './ssh.service.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = 21117;
const STATUS_START = '---DEMENTIA_RUSTDESK_STATUS---';
const STATUS_END = '---END_DEMENTIA_RUSTDESK_STATUS---';
const deletingNodes = new Set<number>();

type ContainerState = 'running' | 'stopped' | 'missing';

export interface RustdeskStatus {
  status: 'running' | 'stopped' | 'partial' | 'not_installed';
  hbbs: ContainerState;
  hbbr: ContainerState;
  id_server: string;
  relay_server: string;
  public_key: string | null;
  relay_mismatch?: boolean;
  configured_relay_server?: string;
}

function loadServer(serverId: number): ServerRow {
  const server = db.prepare('SELECT * FROM servers WHERE id = ?').get(serverId) as ServerRow | undefined;
  if (!server) throw new HttpError(404, `Сервер #${serverId} не найден`);
  if (server.remote_panel_id) throw new HttpError(400, 'Это нода партнёра: у неё нет SSH-доступа');
  return server;
}

function deployScript(): string {
  const candidates = [
    path.resolve(__dirname, '../scripts/deploy-rustdesk.sh'),
    path.resolve(process.cwd(), 'src/scripts/deploy-rustdesk.sh'),
    path.resolve(process.cwd(), 'dist/scripts/deploy-rustdesk.sh'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return fs.readFileSync(candidate, 'utf-8');
  }
  throw new Error('Установочный скрипт deploy-rustdesk.sh не найден');
}

function validatePublicKey(value: string): string | null {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return null;
  const decoded = Buffer.from(value, 'base64');
  return decoded.length === 32 && decoded.toString('base64') === value ? value : null;
}

function parseConfiguredRelayHost(value: string | undefined): string | null {
  if (!value || value === '-') return null;
  const raw = value.startsWith('[') && value.endsWith(']') ? value.slice(1, -1) : value;
  return isValidHost(raw) ? formatEndpointHost(raw) : null;
}

function parseStatus(output: string, server: ServerRow): RustdeskStatus {
  const start = output.indexOf(STATUS_START);
  const end = output.indexOf(STATUS_END, start + STATUS_START.length);
  if (start < 0 || end < 0) throw new HttpError(502, 'Скрипт не вернул состояние RustDesk');
  const values = new Map(output.slice(start + STATUS_START.length, end).trim().split(/\r?\n/).map((line) => {
    const separator = line.indexOf('=');
    return separator < 0 ? ['', ''] : [line.slice(0, separator), line.slice(separator + 1)];
  }));
  const hbbs = values.get('hbbs');
  const hbbr = values.get('hbbr');
  if (!['running', 'stopped', 'missing'].includes(hbbs ?? '') || !['running', 'stopped', 'missing'].includes(hbbr ?? '')) {
    throw new HttpError(502, 'Скрипт вернул некорректное состояние RustDesk');
  }
  const keyValue = values.get('public_key') ?? '-';
  const publicKey = keyValue === '-' ? null : validatePublicKey(keyValue);
  if (keyValue !== '-' && !publicKey) throw new HttpError(502, 'Скрипт вернул некорректный публичный ключ RustDesk');
  const installed = hbbs !== 'missing' || hbbr !== 'missing';
  const status = !installed
    ? 'not_installed'
    : hbbs === 'running' && hbbr === 'running'
      ? 'running'
      : hbbs === 'stopped' && hbbr === 'stopped'
        ? 'stopped'
        : 'partial';
  const expectedRelayHost = formatEndpointHost(server.host);
  const configuredRelayHost = installed ? parseConfiguredRelayHost(values.get('relay_host')) : null;
  const relayMismatch = Boolean(configuredRelayHost && configuredRelayHost !== expectedRelayHost);
  return {
    status,
    hbbs: hbbs as ContainerState,
    hbbr: hbbr as ContainerState,
    id_server: server.host,
    relay_server: `${expectedRelayHost}:${PORT}`,
    public_key: publicKey,
    ...(relayMismatch ? { relay_mismatch: true, configured_relay_server: `${configuredRelayHost}:${PORT}` } : {}),
  };
}

function savePublicKey(serverId: number, key: string | null): void {
  const previous = db.prepare('SELECT rustdesk_public_key FROM servers WHERE id = ?').get(serverId) as { rustdesk_public_key: string | null } | undefined;
  if (!previous || previous.rustdesk_public_key === key) return;
  db.prepare('UPDATE servers SET rustdesk_public_key = ? WHERE id = ?').run(key, serverId);
  LiveService.notify('servers');
}

async function runScript(server: ServerRow, mode: 'install' | 'status' | 'remove'): Promise<{ stdout: string; stderr: string }> {
  const credentials = ProvisionService.getCredentials(server);
  const relayHost = formatEndpointHost(server.host);
  const command = `${SshService.sudo(credentials)}env RUSTDESK_MODE=${shellQuote(mode)} RUSTDESK_RELAY_HOST=${shellQuote(relayHost)} bash -c 'script=$(cat); exec bash -c "$script" rustdesk'`;
  let result: Awaited<ReturnType<typeof SshService.executeCommand>>;
  try {
    result = await SshService.executeCommand(credentials, command, {
      input: deployScript(),
      timeoutMs: mode === 'install' ? 20 * 60 * 1000 : 2 * 60 * 1000,
    });
  } catch {
    throw new HttpError(502, `Не удалось подключиться по SSH для операции RustDesk (${mode})`);
  }
  if (result.code !== 0) {
    const detail = result.stderr.trim().slice(0, 300);
    throw new HttpError(502, `Не удалось ${mode === 'install' ? 'установить' : mode === 'remove' ? 'удалить' : 'проверить'} RustDesk${detail ? `: ${detail}` : ` (код ${result.code})`}`);
  }
  return result;
}

function ensureNotMigrating(): void {
  if (MigrationService.isBackgroundPaused()) throw new HttpError(423, 'Операции с нодами приостановлены на время переноса панели');
}

function ensureNodeNotDeleting(serverId: number): void {
  if (deletingNodes.has(serverId)) throw new HttpError(409, 'Нода удаляется из панели');
}

function response(server: ServerRow, status: Omit<RustdeskStatus, 'id_server' | 'relay_server'>): RustdeskStatus {
  return {
    ...status,
    id_server: server.host,
    relay_server: `${formatEndpointHost(server.host)}:${PORT}`,
  };
}

async function removeRustdesk(serverId: number, server: ServerRow): Promise<void> {
  const result = await runScript(server, 'remove');
  if (!result.stdout.includes('---DEMENTIA_RUSTDESK_REMOVED---')) throw new HttpError(502, 'Скрипт не подтвердил удаление RustDesk');
  savePublicKey(serverId, null);
  EventService.log('info', 'rustdesk.removed', `RustDesk Server удалён с ноды «${server.name}»`, { kind: 'server', id: serverId });
}

export class RustdeskService {
  static async status(serverId: number): Promise<RustdeskStatus> {
    ensureNodeNotDeleting(serverId);
    return runExclusive(serverId, async () => {
      ensureNodeNotDeleting(serverId);
      ensureNotMigrating();
      const server = loadServer(serverId);
      const result = await runScript(server, 'status');
      const status = parseStatus(result.stdout, server);
      savePublicKey(serverId, status.public_key);
      return status;
    });
  }

  static async install(serverId: number): Promise<RustdeskStatus> {
    ensureNodeNotDeleting(serverId);
    return runExclusive(serverId, async () => {
      ensureNodeNotDeleting(serverId);
      ensureNotMigrating();
      const server = loadServer(serverId);
      let result: Awaited<ReturnType<typeof runScript>>;
      try {
        result = await runScript(server, 'install');
      } catch (error) {
        try {
          const current = parseStatus((await runScript(server, 'status')).stdout, server);
          savePublicKey(serverId, current.public_key);
        } catch {
          // Keep the persisted key when SSH cannot confirm the remote state.
        }
        throw error;
      }
      const lines = result.stdout.split(/\r?\n/);
      const markerIndex = lines.indexOf('---DEMENTIA_RUSTDESK_OK---');
      const publicKey = markerIndex >= 0 ? validatePublicKey(lines[markerIndex + 1]?.trim() ?? '') : null;
      if (!publicKey) throw new HttpError(502, 'Скрипт не подтвердил успешную установку RustDesk или вернул некорректный публичный ключ');
      savePublicKey(serverId, publicKey);
      EventService.log('info', 'rustdesk.installed', `RustDesk Server установлен на ноде «${server.name}»`, { kind: 'server', id: serverId });
      return response(server, { status: 'running', hbbs: 'running', hbbr: 'running', public_key: publicKey });
    });
  }

  static async remove(serverId: number): Promise<void> {
    ensureNodeNotDeleting(serverId);
    return runExclusive(serverId, async () => {
      ensureNodeNotDeleting(serverId);
      ensureNotMigrating();
      const server = loadServer(serverId);
      await removeRustdesk(serverId, server);
    });
  }

  static acquireNodeDeletion(serverId: number): { ready: Promise<void>; release: () => void } {
    if (deletingNodes.has(serverId)) throw new HttpError(409, 'Удаление ноды уже выполняется');
    deletingNodes.add(serverId);
    return {
      ready: runExclusive(serverId, async () => {}),
      release: () => deletingNodes.delete(serverId),
    };
  }

  static removeForNodeDeletion(serverId: number): Promise<void> {
    if (!deletingNodes.has(serverId)) throw new HttpError(409, 'Нода не находится в процессе удаления');
    return runExclusive(serverId, async () => {
      ensureNotMigrating();
      const server = loadServer(serverId);
      await removeRustdesk(serverId, server);
    });
  }
}
