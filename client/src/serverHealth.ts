import type { Server, ServerIndicator, ServerMetricsPoint, ServerMonitorStatus } from './types';

/** Меньше 10% свободного места. Точное отношение free/total важнее округлённого процента заполнения. */
export function diskNearlyFull(metrics: Pick<ServerMetricsPoint, 'disk_total' | 'disk_free' | 'disk_percent'> | null | undefined): boolean {
  if (!metrics) return false;
  if (metrics.disk_total !== null && metrics.disk_total > 0 && metrics.disk_free !== null) {
    return metrics.disk_free / metrics.disk_total < 0.1;
  }
  return metrics.disk_percent !== null && metrics.disk_percent > 90;
}

function legacyMonitorStatus(status: Server['status']): ServerMonitorStatus {
  if (status === 'online') return 'online';
  if (status === 'offline' || status === 'error') return status;
  return 'pending';
}

/**
 * Индикатор связности хоста. В API он вычисляется сервером; fallback нужен тестовым и старым снимкам данных.
 * Потеря связи важнее любых метрик, а жёлтый означает именно нехватку свободного места на диске.
 */
export function serverIndicator(server: Server): ServerIndicator {
  if (server.indicator) return server.indicator;
  if (server.installing || server.status === 'installing') return 'installing';
  const remote = server.remote_panel_id !== null && server.remote_panel_id !== undefined;
  const monitor = remote
    ? legacyMonitorStatus(server.status)
    : server.monitor_status ?? legacyMonitorStatus(server.status);
  if (monitor === 'offline' || monitor === 'error') return 'bad';
  if (monitor !== 'online') return 'idle';
  return diskNearlyFull(server.metrics) ? 'warn' : 'ok';
}

export function serverReachable(server: Server): boolean {
  const indicator = serverIndicator(server);
  return indicator === 'ok' || indicator === 'warn';
}

/** Недоступные серверы могут сохранять устаревшие показания. Нулевые значения учитываются. */
export function fleetLoad(servers: Server[]) {
  const available = servers.filter(serverReachable);
  const mean = (field: 'cpu_percent' | 'ram_percent') => {
    const values = available.map(s => s.metrics?.[field]).filter((v): v is number => v != null && Number.isFinite(v));
    return values.length ? Math.round(values.reduce((sum, n) => sum + n, 0) / values.length) : null;
  };
  return { online: available.length, cpu: mean('cpu_percent'), ram: mean('ram_percent') };
}

export const SERVER_INDICATOR_LABEL: Record<ServerIndicator, string> = {
  ok: 'В сети',
  warn: 'Мало места на диске',
  bad: 'Нет связи',
  idle: 'Ожидает опроса',
  installing: 'Идёт установка',
};

export const SERVER_INDICATOR_DOT: Record<ServerIndicator, string> = {
  ok: 'bg-ok',
  warn: 'bg-warn',
  bad: 'bg-bad',
  idle: 'bg-faint',
  installing: 'bg-warn animate-pulse',
};

export const SERVER_INDICATOR_BADGE: Record<ServerIndicator, string> = {
  ok: 'bg-ok-soft text-ok',
  warn: 'bg-warn-soft text-warn',
  bad: 'bg-bad-soft text-bad',
  idle: 'bg-soft text-muted',
  installing: 'bg-warn-soft text-warn',
};
