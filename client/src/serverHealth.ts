import { parseServerDate } from './utils';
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

/** Пропуски опроса не должны превращать старые показатели в текущую нагрузку. */
export function freshMetrics(server: Server, now: number) {
  const point = server.metrics;
  if (!serverReachable(server) || !point) return null;
  if (!point.recorded_at) return point; // Старые снимки без отметки времени.
  const age = now - parseServerDate(point.recorded_at).getTime();
  return age >= -60_000 && age <= 5 * 60_000 ? point : null;
}

export function fleetLoad(servers: Server[], now = Date.now()) {
  const available = servers.filter(serverReachable);
  const samples = available.map(s => freshMetrics(s, now));
  const mean = (field: 'cpu_percent' | 'ram_percent' | 'disk_percent') => {
    const values = samples.map(point => point?.[field]).filter((v): v is number => v != null && Number.isFinite(v));
    return { count: values.length, value: values.length ? Math.round(values.reduce((sum, n) => sum + n, 0) / values.length) : null };
  };
  const cpu = mean('cpu_percent');
  const ram = mean('ram_percent');
  const disk = mean('disk_percent');
  return { online: available.length, disk: disk.value, diskCount: disk.count, cpu: cpu.value, ram: ram.value, cpuCount: cpu.count, ramCount: ram.count };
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
