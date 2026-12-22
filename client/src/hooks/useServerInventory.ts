import { useEffect, useState } from 'react';
import { hostsApi, type MonitoredHost } from '../api/hosts';
import type { Server } from '../types';

type InventoryServer = Pick<Server, 'id' | 'name' | 'host' | 'remote_panel_id' | 'agent_managed'>;

export function useServerInventory(servers: InventoryServer[], enabled: boolean) {
  const signature = servers.map(server => server.id + '/' + Number(!!server.agent_managed)).join(',');
  const [hosts, setHosts] = useState<MonitoredHost[]>();
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const refresh = () => setRevision(n => n + 1);
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    async function load() {
      try {
        const next = await hostsApi.list();
        if (cancelled) return;
        setHosts(next);
        setError('');
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : 'Не удалось обновить мониторинг');
      }
    }
    void load();
    const timer = window.setInterval(() => { if (!document.hidden) void load(); }, 20_000);
    return () => { window.clearInterval(timer); cancelled = true; };
  }, [revision, enabled, signature]);

  useEffect(() => {
    if (!enabled) return;
    const waiting = hosts?.some(h => h.kind === 'agent' && h.online &&
      (h.update?.state === 'queued' || h.desiredRevision !== h.appliedRevision));
    if (!waiting && !hosts?.some(h => h.kind === 'agent' &&
      (h.sshUpgrade?.state === 'running' || h.update?.state === 'running'))) return;
    const poll = window.setTimeout(() => { if (!document.hidden) setRevision(n => n + 1); }, waiting ? 1000 : 3000);
    return () => window.clearTimeout(poll);
  }, [hosts, enabled]);

  const local = servers.filter(server => server.remote_panel_id === null);
  const names = new Map(local.map(server => [server.id, server.name]));
  const byServer = new Map<number, MonitoredHost>();
  const entries = enabled ? hosts ?? [] : [];
  const standalone = entries.filter(host => {
    if (host.kind === 'local') return true;
    for (const id of host.serverIds) if (names.has(id)) byServer.set(id, host);
    return !host.serverIds.some(id => names.has(id));
  });
  const available = local.filter(server => !byServer.has(server.id));
  return { entries, standalone, byServer, available, names, refresh, error, loading: enabled && !hosts && !error };
}
