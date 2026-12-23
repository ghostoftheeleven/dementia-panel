import { assignServiceWorker, isServiceWorker, serviceProvider } from './service-workers.js';
import { db } from '../db/index.js';
import type { ServerRow } from '../db/types.js';
import { workers } from '../extensions/workers.js';
import { HttpError } from '../utils/http.js';
import { AgentJobs } from './agent-jobs.js';
import { PluginRuntime } from './plugin-runtime.service.js';
import { isExclusiveBusy } from './provision-queue.js';
import { LiveService } from './live.service.js';
import { compareVersions } from './version.service.js';

function provider(id: string) {
  if (!Object.hasOwn(workers, id)) return;
  const row = db.prepare("SELECT version,manifest_json FROM installed_plugins WHERE id=? AND repo_id='official' AND enabled=1").get(id);
  if (!row) return;
  let manifest;
  try { manifest = JSON.parse(String(row.manifest_json)); } catch { return; }
  if (manifest?.id !== id || manifest.version !== row.version || manifest.kind !== 'runtime') return;
  const protocol = PluginRuntime.agentProtocol(id, String(row.version));
  if (protocol) return { protocol, name: String(manifest.name || id) };
}

export function workerForProtocol(protocol: string) {
  return Object.keys(workers).find(id => provider(id)?.protocol === protocol);
}

export function pluginWorkers(hostId: number) {
  const linked = db.prepare(`SELECT id,name,protocol,agent_plugin_id,host_id,
    (coalesce(ssh_key,'')<>'' OR coalesce(ssh_password,'')<>'') AS has_ssh FROM servers WHERE
    (host_id=? OR (host_id IS NULL AND (agent_plugin_id IS NOT NULL OR EXISTS(
      SELECT 1 FROM agent_service_bindings WHERE server_id=servers.id)))) AND remote_panel_id IS NULL ORDER BY id`)
    .all(hostId);
  return Object.entries(workers).flatMap(([pluginId, pin]) => {
    if (isServiceWorker(pluginId)) {
      const service = serviceProvider(pluginId);
      const selected = new Map(db.prepare('SELECT server_id,host_id FROM agent_service_bindings WHERE plugin_id=?')
        .all(pluginId).map(row => [row.server_id, row.host_id]));
      if (!service && !linked.some(row => selected.has(row.id))) return [];
      return [{
        pluginId, ...pin, name: service?.name ?? pluginId, protocol: undefined,
        ready: !!service && AgentJobs.supports(hostId, pluginId),
        servers: linked.filter(row => row.host_id === hostId || selected.has(row.id))
          .map(row => ({ id: row.id, name: row.name, ...(row.has_ssh ? {hasSsh:true} : {}), enabled: row.host_id === hostId && selected.get(row.id) === hostId })),
      }];
    }
    const current = provider(pluginId);
    if (!current && !linked.some(row => row.agent_plugin_id === pluginId)) return [];
    return [{
      pluginId, name: current?.name ?? pluginId, protocol: current?.protocol,
      ready: !!current && AgentJobs.supports(hostId, pluginId),
      ...pin,
      servers: linked.filter(row => row.agent_plugin_id === pluginId || row.protocol === current?.protocol)
        .map(row => ({ id: row.id, name: row.name, ...(row.has_ssh ? {hasSsh:true} : {}), enabled: row.host_id === hostId && row.agent_plugin_id === pluginId })),
    }];
  });
}

export function configureWorker(hostId: number, serverId: number, pluginId: string, enabled: boolean) {
  if (isExclusiveBusy(serverId)) throw new HttpError(409, 'Дождитесь завершения заданий сервера');
  return setWorkerTransport(hostId, serverId, pluginId, enabled);
}

// Conversion already owns the server queue while committing the new link.
export function setWorkerTransport(hostId: number, serverId: number, pluginId: string, enabled: boolean) {
  const server = db.prepare(`SELECT * FROM servers WHERE id=? AND (host_id=? OR
    (host_id IS NULL AND (agent_plugin_id=? OR EXISTS(SELECT 1 FROM agent_service_bindings
      WHERE server_id=servers.id AND plugin_id=?)))) AND remote_panel_id IS NULL`)
    .get(serverId, hostId, pluginId, pluginId) as ServerRow | undefined;
  if (!server) throw new HttpError(409, 'Сначала свяжите сервер с агентом');
  if (db.prepare("SELECT 1 FROM agent_jobs WHERE server_id=? AND (state IN ('queued','running') OR (state='unknown' AND expires_at>?))")
    .get(serverId, Date.now())) throw new HttpError(409, 'Дождитесь завершения заданий сервера');
  if (isServiceWorker(pluginId)) {
    if (enabled && !server.host_id && server.agent_plugin_id) {
      throw new HttpError(409, 'Сначала подтвердите привязку VPN к новому агенту');
    }
    assignServiceWorker(hostId, serverId, pluginId, enabled);
    LiveService.notify(['servers']);
    return;
  }
  if (enabled) {
    if (provider(pluginId)?.protocol !== server.protocol || !AgentJobs.supports(hostId, pluginId)) {
      throw new HttpError(409, 'Разрешите плагин на ноде и дождитесь подключения его исполнителя');
    }
    if (db.prepare('SELECT 1 FROM servers WHERE host_id=? AND agent_plugin_id=? AND id<>?').get(hostId, pluginId, serverId)) {
      throw new HttpError(409, 'Исполнитель уже назначен другому серверу');
    }
  } else if (server.agent_plugin_id !== pluginId || !(server.ssh_key || server.ssh_password)) {
    throw new HttpError(409, 'Для возврата на SSH сначала сохраните данные подключения к серверу');
  }
  db.prepare('UPDATE servers SET agent_plugin_id=?,host_id=? WHERE id=?').run(enabled ? pluginId : null, enabled ? hostId : server.host_id ?? null, serverId);
  LiveService.notify(['servers']);
}

export function hasPluginTask(server: ServerRow, pluginId: string): boolean {
  return server.agent_plugin_id === pluginId;
}

function supportsWorkerSha(hostId: number): boolean {
  if (AgentJobs.automatic(hostId)) return true;
  const row = db.prepare("SELECT json_extract(metrics_json,'$.version') AS version FROM hosts WHERE id=? AND revoked_at IS NULL")
    .get(hostId) as { version?: unknown } | undefined;
  return typeof row?.version === 'string' && /^\d+\.\d+\.\d+$/.test(row.version)
    && compareVersions('v' + row.version, 'v1.3.0') >= 0;
}

export async function pluginTask(server: ServerRow, pluginId: string, operation: string,
  payload: Record<string, unknown>, onLog?: (chunk: string) => void) {
  // A stale row may not silently change transport between inspect and apply.
  const current = db.prepare('SELECT agent_plugin_id,host_id FROM servers WHERE id=?').get(server.id);
  if (!current?.agent_plugin_id && !server.agent_plugin_id) return null;
  const hostId = server.host_id;
  if (!hostId || server.agent_plugin_id !== pluginId || current?.host_id !== hostId) {
    throw new HttpError(409, 'Проверьте привязку исполнителя плагина к ноде');
  }
  const authorized = () => provider(pluginId)?.protocol === server.protocol && !!db.prepare(
    'SELECT 1 FROM servers WHERE id=? AND host_id=? AND agent_plugin_id=? AND protocol=? AND remote_panel_id IS NULL')
    .get(server.id, hostId, pluginId, server.protocol);
  onLog?.('Выполнение через агент…\n');
  // 1.2 agents reject unknown fields. Preserve their original VPN operations only.
  const automatic = AgentJobs.automatic(hostId);
  const shaCapable = automatic || supportsWorkerSha(hostId);
  if (!shaCapable && (operation === 'update' || payload.mode === 'extraPorts')) {
    throw new HttpError(409, 'Обновите агент один раз в разделе «Управление агентом»');
  }
  const result = await AgentJobs.task(hostId, server.id, pluginId, operation, payload, authorized,
    shaCapable ? workers[pluginId].sha256 : undefined);
  if (result.code === 125) {
    throw new HttpError(409, automatic
      ? 'Агент не смог проверить исполнитель. Проверьте доступ к официальному каталогу и версию панели.'
      : 'Исполнитель на ноде устарел или отклонил задание. Обновите исполнитель или включите управление плагинами в разделе «Управление агентом».');
  }
  return result;
}
