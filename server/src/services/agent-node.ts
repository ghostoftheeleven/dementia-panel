import { db, transaction } from '../db/index.js';
import type { ServerRow } from '../db/types.js';
import { assertEndpointFree, insertServer } from '../extensions/vpn/routes/server-store.js';
import { HttpError } from '../utils/http.js';
import { isValidHost } from '../utils/net.js';
import { DEFAULT_VLESS_PORT } from '../utils/vless-params.js';
import { agentInventory, assertAgentHost } from './agent-management.js';
import { configureWorker, pluginWorkers } from './agent-tasks.js';
import { upgradingViaSsh } from './agent-upgrade-state.js';
import { MigrationService } from './migration.service.js';
import { isExclusiveBusy } from './provision-queue.js';

function localAddress(hostId: number, hostname: string) {
  // A hostname is a display address, never an identity. Multiple agents can
  // have the same hostname (or no usable DNS name at all).
  const taken = (name: string) => db.prepare('SELECT 1 FROM servers WHERE lower(host)=lower(?)').get(name);
  if (isValidHost(hostname) && !taken(hostname)) return hostname;
  let name = `agent-${hostId}.invalid`;
  for (let i=1; taken(name); i++) name = `agent-${hostId}-${i}.invalid`;
  return name;
}

// A node is prepared synchronously. An interrupted or cancelled installation
// can retry with the same binding, without a second node or an SSH fallback.
export function prepareAgentNode(hostId: number, pluginId: string, address?: string) {
  if (MigrationService.isBackgroundPaused()) throw new HttpError(423, 'Панель переносится');
  return transaction(() => {
    assertAgentHost(hostId);
    const host = db.prepare('SELECT name,hostname,agent_updating FROM hosts WHERE id=?').get(hostId)!;
    const worker = pluginWorkers(hostId).find(item => item.pluginId === pluginId);
    if (!worker?.ready) throw new HttpError(409, 'Проверьте плагин в панели и подключение агента');
    const now = Date.now();
    if (host.agent_updating || upgradingViaSsh(hostId) || db.prepare(`SELECT 1 FROM agent_jobs WHERE host_id=? AND
      (state IN ('queued','running') OR (state='unknown' AND expires_at>?)) UNION ALL
      SELECT 1 FROM agent_controls WHERE host_id=? AND finished_at IS NULL AND expires_at>?`).get(hostId,now,hostId,now)) {
      throw new HttpError(409, 'Дождитесь завершения заданий агента');
    }
    const nodes = db.prepare(`SELECT * FROM servers WHERE host_id=? AND remote_panel_id IS NULL ORDER BY id`)
      .all(hostId) as unknown as ServerRow[];
    if (nodes.some(n => isExclusiveBusy(n.id) || n.status === 'installing')) {
      throw new HttpError(409, 'Дождитесь завершения операции на сервере');
    }
    if (agentInventory(hostId).services.some(s => s.pluginId === pluginId) ||
        nodes.some(n => n.protocol === worker.protocol && n.deployed_port != null)) {
      throw new HttpError(409, 'Плагин уже установлен на этой машине. Откройте плагин для управления.');
    }
    const endpoint = address?.trim();
    if (endpoint && !isValidHost(endpoint)) throw new HttpError(400, 'Укажите IP-адрес или имя хоста без пути и порта');
    const bound = worker.servers.find(s => s.enabled);
    if (bound) {
      if (endpoint && !nodes.some(n => n.id === bound.id && n.host.toLowerCase() === endpoint.toLowerCase())) {
        throw new HttpError(409, 'Плагин уже привязан к другому адресу. Проверьте настройки сервера.');
      }
      return Number(bound.id);
    }

    const needsAddress = !!worker.protocol || pluginId === 'rustdesk';
    if (needsAddress && !endpoint) throw new HttpError(400, 'Укажите адрес сервера, доступный клиентам');
    const protocol = worker.protocol === 'vless' ? 'vless' : 'awg';
    // Share an agent-only node across services. Never take over an SSH record,
    // a disconnected registration, or an active VPN.
    const reuse = nodes.find(n => !n.ssh_password && !n.ssh_key &&
      (!endpoint || n.host.toLowerCase() === endpoint.toLowerCase()) &&
      (!worker.protocol || (n.protocol === protocol && !n.agent_plugin_id && n.status === 'uninstalled' && n.deployed_port == null)));
    let id = reuse?.id;
    if (!id) {
      const target = endpoint || localAddress(hostId, String(host.hostname));
      const port = protocol === 'vless' ? DEFAULT_VLESS_PORT : 51820;
      assertEndpointFree(target, port, protocol);
      id = insertServer({
        name: String(host.name), host: target, sshPort: 22, sshUser: 'root', sshPassword: null, sshKey: null,
        awgPort: port, subnet: protocol === 'vless' ? '' : '10.8.0.1/24', protocol,
      });
      db.prepare('UPDATE servers SET host_id=? WHERE id=?').run(hostId,id);
    }
    configureWorker(hostId,id,pluginId,true);
    return id;
  });
}
