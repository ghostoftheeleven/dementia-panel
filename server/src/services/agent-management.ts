import { db } from '../db/index.js';
import type { ServerRow } from '../db/types.js';
import { HttpError } from '../utils/http.js';
import { PluginRuntime } from './plugin-runtime.service.js';

export function assertAgentHost(id: number, windows = false) {
  const host = db.prepare("SELECT metrics_json FROM hosts WHERE id=? AND kind='agent' AND revoked_at IS NULL").get(id);
  if (!host) {
    throw new HttpError(404, 'Агент не найден');
  }
  if ((!!host.metrics_json && JSON.parse(String(host.metrics_json)).platform === 'windows') !== windows) {
    throw new HttpError(409, 'Проверьте платформу агента. На Windows доступны мониторинг и Sirena');
  }
}

interface AgentService {
  pluginId: string;
  serverId: number;
  container: string;
  name: string;
}

// Never infer a target from the request, an IP address, or a fresh catalog entry.
export function agentInventory(hostId: number, serverId?: number) {
  const plugins: { pluginId: string; name: string }[] = [];
  const services: AgentService[] = [];
  const host = db.prepare('SELECT approved_services FROM hosts WHERE id=? AND management_enabled=1 AND revoked_at IS NULL').get(hostId);
  const local: { pluginId: string; container: string }[] = host ? JSON.parse(String(host.approved_services)) : [];
  // ID 0 обозначает локальное разрешение без учётных данных SSH. Привязанная
  // запись приоритетнее, чтобы не обойти очередь операций её сервера.
  if (serverId === 0) serverId = undefined;
  const servers = db.prepare(`SELECT * FROM servers WHERE host_id=? AND remote_panel_id IS NULL
    AND (? IS NULL OR id=?) ORDER BY id`).all(hostId, serverId ?? null, serverId ?? null) as unknown as ServerRow[];
  const installed = db.prepare('SELECT id,version,manifest_json FROM installed_plugins WHERE enabled=1 ORDER BY id')
    .all() as { id: string; version: string; manifest_json: string }[];
  for (const plugin of installed) {
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(plugin.id)) continue;
    let manifest;
    try { manifest = JSON.parse(plugin.manifest_json); } catch { continue; }
    if (!manifest || manifest.id !== plugin.id || manifest.version !== plugin.version) continue;
    const name = typeof manifest.name === 'string' ? manifest.name : plugin.id;
    plugins.push({ pluginId: plugin.id, name });
    for (const server of servers) {
      const targets = manifest.kind === 'docker-service'
        ? db.prepare(`SELECT container_name FROM server_plugin_instances WHERE plugin_id=? AND server_id=?
            AND NOT (plugin_id IN ('privatebin','librespeed') AND status='error' AND published_port IS NULL)`)
            .all(plugin.id, server.id).map(row => row.container_name)
        : PluginRuntime.agentTargets(plugin.id, plugin.version, server);
      for (const container of targets) {
        if (typeof container !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(container)) continue;
        services.push({ pluginId: plugin.id, serverId: server.id, container, name });
      }
    }
    if (!serverId) for (const {pluginId, container} of local) {
      if (pluginId !== plugin.id || services.some(s => s.pluginId === pluginId && s.container === container)) continue;
      services.push({ pluginId, serverId: 0, container, name });
    }
  }
  return { plugins, services: services.map(service => ({
    ...service, approved: local.some(item => item.pluginId === service.pluginId && item.container === service.container),
  })) };
}

export function agentServices(hostId: number, serverId?: number) {
  return agentInventory(hostId, serverId).services;
}

export function resolveAgentTarget(hostId: number, serverId: number, pluginId: string, expected?: string) {
  if (!expected) return null;
  return agentServices(hostId, serverId).find(s => s.serverId === serverId && s.pluginId === pluginId && s.container === expected)?.container ?? null;
}
