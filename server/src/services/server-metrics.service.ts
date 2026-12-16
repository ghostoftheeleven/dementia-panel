import { db, transaction } from '../db/index.js';
import type { ServerRow } from '../db/types.js';
import { SshService, type SshCredentials } from './ssh.service.js';
import { EventService } from './event.service.js';

export type MetricsRange = '1h' | '6h' | '24h' | '7d' | '30d' | '1y';
export type MetricsGranularity = 'raw' | '5m' | '1h' | '6h';

export interface ServerMetricsPoint {
  cpu_percent: number | null;
  load_1m: number | null;
  cpu_cores: number | null;
  ram_total: number | null;
  ram_used: number | null;
  ram_free: number | null;
  ram_percent: number | null;
  disk_total: number | null;
  disk_used: number | null;
  disk_free: number | null;
  disk_percent: number | null;
  swap_total?: number | null;
  swap_used?: number | null;
  swap_free?: number | null;
  swap_percent?: number | null;
  uptime_seconds?: number | null;
  cpu_max?: number | null;
  ram_max?: number | null;
  disk_max?: number | null;
  recorded_at: string;
}

export interface ResourceForecastItem {
  status: 'growing' | 'stable' | 'insufficient_data';
  current_percent: number | null;
  slope_per_day: number | null;
  days_to_90: number | null;
  days_to_100: number | null;
  confidence: 'low' | 'medium' | 'high' | null;
  sample_days: number;
}

export interface ServerResourceForecast {
  disk: ResourceForecastItem;
  ram: ResourceForecastItem;
  cpu: ResourceForecastItem;
}

export interface MetricsSummary {
  cpu_avg: number | null;
  cpu_max: number | null;
  ram_avg: number | null;
  ram_max: number | null;
  disk_avg: number | null;
  disk_max: number | null;
}

export interface ServerMetricsHistory {
  range: MetricsRange;
  granularity: MetricsGranularity;
  latest: ServerMetricsPoint | null;
  points: ServerMetricsPoint[];
  summary: MetricsSummary;
  forecast: ServerResourceForecast;
}

export interface CpuSample {
  total: number;
  idle: number;
}

export interface ParsedServerMetrics {
  snapshot: Omit<ServerMetricsPoint, 'recorded_at'>;
  cpuSample: CpuSample | null;
}

type ResourceKey = 'cpu' | 'ram' | 'disk';

interface AlertState {
  active: boolean;
  /** Счётчик подряд идущих замеров выше порога (для ЦП сглаживает секундные всплески) */
  streak: number;
  lastAlertAt: number;
}

const RANGE_SQL: Record<MetricsRange, string> = {
  '1h': '-1 hour',
  '6h': '-6 hours',
  '24h': '-24 hours',
  '7d': '-7 days',
  '30d': '-30 days',
  '1y': '-365 days',
};

const RANGE_GRANULARITY: Record<MetricsRange, MetricsGranularity> = {
  '1h': 'raw',
  '6h': 'raw',
  '24h': 'raw',
  '7d': '5m',
  '30d': '1h',
  '1y': '6h',
};

const RANGE_ROLLUP_BUCKET: Partial<Record<MetricsRange, number>> = {
  '7d': 300,
  '30d': 3600,
  '1y': 21600,
};

const ROLLUP_BUCKETS = [300, 3600, 21600, 86400] as const;
const MAX_POINTS = 120;
const RETENTION_SQL = '-2 days';
const PRUNE_EVERY = 50;

export const HIGH_THRESHOLD = 90;
export const RECOVER_THRESHOLD = 80;
const REMIND_AFTER_MS = 6 * 60 * 60 * 1000;
const CPU_ALERT_STREAK = 2;
const DAY_MS = 86_400_000;

/**
 * Команда чтения метрик с ноды без sudo и без сторонних пакетов:
 * /proc/stat (CPU), /proc/loadavg (LA 1m), nproc (ядра), /proc/meminfo (ОЗУ), df -B1 -P / (ПЗУ).
 */
export const METRICS_COMMAND = [
  "awk '/^cpu / {print \"CPU\", $2,$3,$4,$5,$6,$7,$8,$9}' /proc/stat 2>/dev/null",
  "awk '{print \"LOAD\", $1}' /proc/loadavg 2>/dev/null",
  "nproc 2>/dev/null | awk '{print \"CORES\", $1}'",
  "awk '/^MemTotal:|^MemAvailable:|^MemFree:|^Buffers:|^Cached:|^SwapTotal:|^SwapFree:/ {gsub(/:/, \"\", $1); print \"MEM\", $1, $2}' /proc/meminfo 2>/dev/null",
  "df -B1 -P / 2>/dev/null | awk 'NR==2 {print \"DISK\", $2, $3, $4}'",
  "awk '{print \"UPTIME\", int($1)}' /proc/uptime 2>/dev/null",
].join('; ');

function toFiniteNonNeg(raw: string | undefined): number | null {
  if (!raw) return null;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function clampPercent(value: number): number {
  return round1(Math.min(100, Math.max(0, value)));
}

function formatSize(bytes: number | null): string {
  if (bytes === null || !Number.isFinite(bytes) || bytes < 0) return '—';
  const units = ['Б', 'КБ', 'МБ', 'ГБ', 'ТБ'];
  let v = bytes;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

function parseMetricTime(recordedAt: string): number {
  const value = recordedAt.trim();
  if (!value) return Number.NaN;
  const hasZone = /(?:[zZ]|[+-]\d{2}:?\d{2})$/.test(value);
  const normalized = hasZone ? value : `${value.replace(' ', 'T')}Z`;
  return Date.parse(normalized);
}

function epochSecondsFor(recordedAt?: string): number {
  if (recordedAt) {
    const parsed = parseMetricTime(recordedAt);
    if (Number.isFinite(parsed)) return Math.floor(parsed / 1000);
  }
  return Math.floor(Date.now() / 1000);
}

/**
 * Разбирает вывод METRICS_COMMAND. Нода — недоверенная сторона, поэтому все числа валидируются.
 */
export function parseServerMetrics(stdout: string, prevCpu?: CpuSample | null): ParsedServerMetrics | null {
  let cpuSample: CpuSample | null = null;
  let load1m: number | null = null;
  let cpuCores: number | null = null;
  const mem: Record<string, number> = {};
  let diskTotal: number | null = null;
  let diskUsed: number | null = null;
  let diskFree: number | null = null;
  let uptimeSeconds: number | null = null;

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const parts = line.split(/\s+/);
    const tag = parts[0];

    if (tag === 'CPU' && parts.length >= 5) {
      const nums = parts.slice(1).map((p) => toFiniteNonNeg(p));
      if (nums.slice(0, 4).every((n) => n !== null)) {
        const vals = nums.map((n) => n ?? 0);
        const total = vals.reduce((acc, v) => acc + v, 0);
        // idle (4-й столбец /proc/stat) + iowait (5-й столбец)
        const idle = vals[3] + (vals[4] ?? 0);
        if (total > 0) cpuSample = { total, idle };
      }
    } else if (tag === 'LOAD') {
      const v = toFiniteNonNeg(parts[1]);
      if (v !== null) load1m = Math.round(v * 100) / 100;
    } else if (tag === 'CORES') {
      const v = toFiniteNonNeg(parts[1]);
      if (v !== null && v >= 1 && v <= 4096) cpuCores = Math.trunc(v);
    } else if (tag === 'MEM' && parts.length >= 3) {
      const v = toFiniteNonNeg(parts[2]);
      if (v !== null) mem[parts[1]] = v;
    } else if (tag === 'DISK' && parts.length >= 4) {
      const t = toFiniteNonNeg(parts[1]);
      const u = toFiniteNonNeg(parts[2]);
      const f = toFiniteNonNeg(parts[3]);
      if (t !== null && t > 0 && u !== null && f !== null) {
        diskTotal = Math.round(t);
        diskUsed = Math.round(u);
        diskFree = Math.round(f);
      }
    } else if (tag === 'UPTIME') {
      const v = toFiniteNonNeg(parts[1]);
      if (v !== null) uptimeSeconds = Math.floor(v);
    }
  }

  let cpuPercent: number | null = null;
  if (cpuSample && prevCpu && cpuSample.total > prevCpu.total) {
    const dTotal = cpuSample.total - prevCpu.total;
    const dIdle = Math.max(0, cpuSample.idle - prevCpu.idle);
    cpuPercent = clampPercent(((dTotal - dIdle) / dTotal) * 100);
  } else if (load1m !== null && cpuCores !== null && cpuCores > 0) {
    // На самом первом опросе, пока нет предыдущего /proc/stat, оцениваем загрузку по load_1m / cores
    cpuPercent = clampPercent((load1m / cpuCores) * 100);
  }

  let ramTotal: number | null = null;
  let ramFree: number | null = null;
  let ramUsed: number | null = null;
  let ramPercent: number | null = null;
  if (mem.MemTotal && mem.MemTotal > 0) {
    ramTotal = Math.round(mem.MemTotal * 1024);
    const availKiB =
      mem.MemAvailable !== undefined
        ? mem.MemAvailable
        : (mem.MemFree ?? 0) + (mem.Buffers ?? 0) + (mem.Cached ?? 0);
    ramFree = Math.min(ramTotal, Math.max(0, Math.round(availKiB * 1024)));
    ramUsed = ramTotal - ramFree;
    ramPercent = clampPercent((ramUsed / ramTotal) * 100);
  }

  const diskPercent = diskTotal && diskTotal > 0 && diskUsed !== null
    ? clampPercent((diskUsed / diskTotal) * 100)
    : null;

  let swapTotal: number | null = null;
  let swapFree: number | null = null;
  let swapUsed: number | null = null;
  let swapPercent: number | null = null;
  if (mem.SwapTotal && mem.SwapTotal > 0) {
    swapTotal = Math.round(mem.SwapTotal * 1024);
    swapFree = Math.min(swapTotal, Math.max(0, Math.round((mem.SwapFree ?? 0) * 1024)));
    swapUsed = swapTotal - swapFree;
    swapPercent = clampPercent((swapUsed / swapTotal) * 100);
  }

  if (cpuPercent === null && ramTotal === null && diskTotal === null) {
    return null;
  }

  return {
    snapshot: {
      cpu_percent: cpuPercent,
      load_1m: load1m,
      cpu_cores: cpuCores,
      ram_total: ramTotal,
      ram_used: ramUsed,
      ram_free: ramFree,
      ram_percent: ramPercent,
      disk_total: diskTotal,
      disk_used: diskUsed,
      disk_free: diskFree,
      disk_percent: diskPercent,
      swap_total: swapTotal,
      swap_used: swapUsed,
      swap_free: swapFree,
      swap_percent: swapPercent,
      uptime_seconds: uptimeSeconds,
    },
    cpuSample,
  };
}

/**
 * Прореживает длинную серию до maxPoints точек, сохраняя первую, последнюю и равномерные выборки.
 */
export function downsamplePoints<T>(points: T[], maxPoints = MAX_POINTS): T[] {
  if (points.length <= maxPoints) return points;
  const result: T[] = [];
  const step = (points.length - 1) / (maxPoints - 1);
  for (let i = 0; i < maxPoints; i++) {
    result.push(points[Math.round(i * step)]);
  }
  return result;
}

function insufficientForecast(currentPercent: number | null, sampleDays: number): ResourceForecastItem {
  return {
    status: 'insufficient_data',
    current_percent: currentPercent,
    slope_per_day: null,
    days_to_90: null,
    days_to_100: null,
    confidence: null,
    sample_days: sampleDays,
  };
}

export function computeResourceForecast(points: Array<{ recorded_at: string; value: number | null }>): ResourceForecastItem {
  const valid = points
    .map((point) => ({ time: parseMetricTime(point.recorded_at), value: point.value }))
    .filter((point): point is { time: number; value: number } =>
      Number.isFinite(point.time) && point.value !== null && Number.isFinite(point.value)
    )
    .sort((a, b) => a.time - b.time);

  const current = valid.length > 0 ? valid[valid.length - 1].value : null;
  const sampleDays = valid.length >= 2 ? (valid[valid.length - 1].time - valid[0].time) / DAY_MS : 0;
  if (valid.length < 4 || sampleDays < 0.25) {
    return insufficientForecast(current, sampleDays);
  }

  const x0 = valid[0].time;
  const xs = valid.map((point) => (point.time - x0) / DAY_MS);
  const ys = valid.map((point) => point.value);
  const meanX = xs.reduce((sum, x) => sum + x, 0) / xs.length;
  const meanY = ys.reduce((sum, y) => sum + y, 0) / ys.length;
  let numerator = 0;
  let denominator = 0;
  for (let i = 0; i < xs.length; i++) {
    numerator += (xs[i] - meanX) * (ys[i] - meanY);
    denominator += (xs[i] - meanX) ** 2;
  }
  if (denominator === 0) return insufficientForecast(current, sampleDays);

  const slope = numerator / denominator;
  const intercept = meanY - slope * meanX;
  let ssRes = 0;
  let ssTot = 0;
  for (let i = 0; i < xs.length; i++) {
    const predicted = intercept + slope * xs[i];
    ssRes += (ys[i] - predicted) ** 2;
    ssTot += (ys[i] - meanY) ** 2;
  }
  const r2 = ssTot === 0 ? 1 : Math.max(0, Math.min(1, 1 - ssRes / ssTot));
  const confidence = sampleDays >= 7 && r2 >= 0.7 ? 'high' : sampleDays >= 2 && r2 >= 0.4 ? 'medium' : 'low';

  if (slope <= 0.05) {
    return {
      status: 'stable',
      current_percent: current,
      slope_per_day: slope,
      days_to_90: null,
      days_to_100: null,
      confidence,
      sample_days: sampleDays,
    };
  }

  const capDays = (days: number) => round1(Math.min(3650, Math.max(0, days)));
  return {
    status: 'growing',
    current_percent: current,
    slope_per_day: slope,
    days_to_90: current !== null && current >= 90 ? 0 : capDays((90 - (current ?? 0)) / slope),
    days_to_100: current !== null && current >= 100 ? 0 : capDays((100 - (current ?? 0)) / slope),
    confidence,
    sample_days: sampleDays,
  };
}

function averageAndMax(points: ServerMetricsPoint[], avgKey: 'cpu_percent' | 'ram_percent' | 'disk_percent', maxKey: 'cpu_max' | 'ram_max' | 'disk_max') {
  let sum = 0;
  let count = 0;
  let max: number | null = null;
  for (const point of points) {
    const avg = point[avgKey];
    if (avg !== null && avg !== undefined && Number.isFinite(avg)) {
      sum += avg;
      count++;
    }
    const peak = point[maxKey] ?? avg;
    if (peak !== null && peak !== undefined && Number.isFinite(peak)) {
      max = max === null ? peak : Math.max(max, peak);
    }
  }
  return {
    avg: count > 0 ? round1(sum / count) : null,
    max: max === null ? null : round1(max),
  };
}

function computeSummary(points: ServerMetricsPoint[]): MetricsSummary {
  const cpu = averageAndMax(points, 'cpu_percent', 'cpu_max');
  const ram = averageAndMax(points, 'ram_percent', 'ram_max');
  const disk = averageAndMax(points, 'disk_percent', 'disk_max');
  return {
    cpu_avg: cpu.avg,
    cpu_max: cpu.max,
    ram_avg: ram.avg,
    ram_max: ram.max,
    disk_avg: disk.avg,
    disk_max: disk.max,
  };
}

function emptyResourceForecast(): ResourceForecastItem {
  return insufficientForecast(null, 0);
}

const RAW_METRICS_SELECT = `
  SELECT cpu_percent, cpu_percent AS cpu_max, load_1m, cpu_cores,
         ram_total, ram_used, ram_free, ram_percent, ram_percent AS ram_max,
         disk_total, disk_used, disk_free, disk_percent, disk_percent AS disk_max,
         swap_total, swap_used, swap_free, swap_percent, uptime_seconds,
         recorded_at
  FROM server_metrics
`;

const ROLLUP_METRICS_SELECT = `
  SELECT cpu_avg AS cpu_percent, cpu_max, load_avg AS load_1m, cpu_cores,
         ram_total, ram_used_avg AS ram_used, ram_free_avg AS ram_free, ram_avg AS ram_percent, ram_max,
         disk_total, disk_used_avg AS disk_used, disk_free_avg AS disk_free, disk_avg AS disk_percent, disk_max,
         swap_total, swap_used_avg AS swap_used, swap_free_avg AS swap_free, swap_avg AS swap_percent,
         uptime_max AS uptime_seconds,
         datetime(bucket_start, 'unixepoch') AS recorded_at
  FROM server_metrics_rollups
`;

function rollupUpsertSql(): string {
  const runningAvg = (column: string) => `
    ${column} = CASE
      WHEN excluded.${column} IS NULL THEN server_metrics_rollups.${column}
      WHEN server_metrics_rollups.${column} IS NULL THEN excluded.${column}
      ELSE (server_metrics_rollups.${column} * server_metrics_rollups.samples + excluded.${column}) / (server_metrics_rollups.samples + 1)
    END`;
  const runningMax = (column: string) => `
    ${column} = CASE
      WHEN excluded.${column} IS NULL THEN server_metrics_rollups.${column}
      WHEN server_metrics_rollups.${column} IS NULL THEN excluded.${column}
      ELSE MAX(server_metrics_rollups.${column}, excluded.${column})
    END`;
  const fresh = (column: string) => `${column} = COALESCE(excluded.${column}, server_metrics_rollups.${column})`;

  return `
    INSERT INTO server_metrics_rollups (
      server_id, bucket_sec, bucket_start, samples,
      cpu_avg, cpu_max, load_avg, cpu_cores,
      ram_total, ram_used_avg, ram_free_avg, ram_avg, ram_max,
      disk_total, disk_used_avg, disk_free_avg, disk_avg, disk_max,
      swap_total, swap_used_avg, swap_free_avg, swap_avg, uptime_max
    ) VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(server_id, bucket_sec, bucket_start) DO UPDATE SET
      samples = server_metrics_rollups.samples + 1,
      ${[
        runningAvg('cpu_avg'),
        runningMax('cpu_max'),
        runningAvg('load_avg'),
        fresh('cpu_cores'),
        fresh('ram_total'),
        runningAvg('ram_used_avg'),
        runningAvg('ram_free_avg'),
        runningAvg('ram_avg'),
        runningMax('ram_max'),
        fresh('disk_total'),
        runningAvg('disk_used_avg'),
        runningAvg('disk_free_avg'),
        runningAvg('disk_avg'),
        runningMax('disk_max'),
        fresh('swap_total'),
        runningAvg('swap_used_avg'),
        runningAvg('swap_free_avg'),
        runningAvg('swap_avg'),
        runningMax('uptime_max'),
      ].join(',\n      ')}
  `;
}

export class ServerMetricsService {
  private static prevCpu = new Map<number, CpuSample>();
  private static alerts = new Map<string, AlertState>();
  private static insertsSincePrune = 0;

  static resetState(): void {
    this.prevCpu.clear();
    this.alerts.clear();
    this.insertsSincePrune = 0;
  }

  static isValidRange(value: unknown): value is MetricsRange {
    return value === '1h' || value === '6h' || value === '24h' || value === '7d' || value === '30d' || value === '1y';
  }

  static granularityFor(range: MetricsRange): MetricsGranularity {
    return RANGE_GRANULARITY[range];
  }

  static emptySummary(): MetricsSummary {
    return { cpu_avg: null, cpu_max: null, ram_avg: null, ram_max: null, disk_avg: null, disk_max: null };
  }

  static emptyForecast(): ServerResourceForecast {
    return { disk: emptyResourceForecast(), ram: emptyResourceForecast(), cpu: emptyResourceForecast() };
  }

  static prune(): void {
    db.prepare(`DELETE FROM server_metrics WHERE recorded_at < datetime('now', ?)`).run(RETENTION_SQL);
    const deleteRollups = db.prepare(`
      DELETE FROM server_metrics_rollups
      WHERE bucket_sec = ? AND bucket_start < unixepoch('now', ?)
    `);
    deleteRollups.run(300, '-8 days');
    deleteRollups.run(3600, '-35 days');
    deleteRollups.run(21600, '-370 days');
    deleteRollups.run(86400, '-1100 days');
    this.insertsSincePrune = 0;
  }

  /**
   * Записывает снимок метрик в БД и проверяет пороги уведомлений.
   */
  static record(serverId: number, serverName: string, snapshot: Omit<ServerMetricsPoint, 'recorded_at'>, nowMs = Date.now(), recordedAt?: string): void {
    const epochSec = epochSecondsFor(recordedAt);
    transaction(() => {
      db.prepare(`
        INSERT INTO server_metrics (
          server_id, cpu_percent, load_1m, cpu_cores,
          ram_total, ram_used, ram_free, ram_percent,
          disk_total, disk_used, disk_free, disk_percent,
          swap_total, swap_used, swap_free, swap_percent, uptime_seconds,
          recorded_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, datetime('now')))
      `).run(
        serverId,
        snapshot.cpu_percent,
        snapshot.load_1m,
        snapshot.cpu_cores,
        snapshot.ram_total,
        snapshot.ram_used,
        snapshot.ram_free,
        snapshot.ram_percent,
        snapshot.disk_total,
        snapshot.disk_used,
        snapshot.disk_free,
        snapshot.disk_percent,
        snapshot.swap_total ?? null,
        snapshot.swap_used ?? null,
        snapshot.swap_free ?? null,
        snapshot.swap_percent ?? null,
        snapshot.uptime_seconds ?? null,
        recordedAt ?? null,
      );

      const upsert = db.prepare(rollupUpsertSql());
      for (const bucketSec of ROLLUP_BUCKETS) {
        const bucketStart = Math.floor(epochSec / bucketSec) * bucketSec;
        upsert.run(
          serverId,
          bucketSec,
          bucketStart,
          snapshot.cpu_percent,
          snapshot.cpu_percent,
          snapshot.load_1m,
          snapshot.cpu_cores,
          snapshot.ram_total,
          snapshot.ram_used,
          snapshot.ram_free,
          snapshot.ram_percent,
          snapshot.ram_percent,
          snapshot.disk_total,
          snapshot.disk_used,
          snapshot.disk_free,
          snapshot.disk_percent,
          snapshot.disk_percent,
          snapshot.swap_total ?? null,
          snapshot.swap_used ?? null,
          snapshot.swap_free ?? null,
          snapshot.swap_percent ?? null,
          snapshot.uptime_seconds ?? null,
        );
      }
    });

    this.insertsSincePrune++;
    if (this.insertsSincePrune >= PRUNE_EVERY) {
      this.prune();
    }

    this.evaluateAlerts(serverId, serverName, snapshot, nowMs);
  }

  /**
   * Собирает системные метрики с ноды по SSH и возвращает результат проверки.
   * Сам вызов не меняет статус ноды: решение принимает ProvisionService, потому что для чистого сервера
   * без VPN этот же запрос является базовой проверкой связи.
   */
  static async collectDetailed(serverId: number, serverName: string, credentials: SshCredentials): Promise<{ ok: boolean; error: string | null; cause?: unknown }> {
    try {
      const result = await SshService.executeCommand(credentials, METRICS_COMMAND, { timeoutMs: 15000 });
      if (result.code !== 0) {
        return { ok: false, error: `Не удалось прочитать системные метрики: ${result.stderr.trim() || `код ${result.code}`}` };
      }
      if (!result.stdout.trim()) return { ok: false, error: 'Нода не вернула системные метрики' };
      const parsed = parseServerMetrics(result.stdout, this.prevCpu.get(serverId));
      if (!parsed) return { ok: false, error: 'Нода вернула системные метрики в неизвестном формате' };
      if (parsed.cpuSample) this.prevCpu.set(serverId, parsed.cpuSample);
      this.record(serverId, serverName, parsed.snapshot);
      return { ok: true, error: null };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err), cause: err };
    }
  }

  /**
   * Собирает системные метрики с ноды по SSH. Ошибка не влияет на статус ноды.
   */
  static async collect(serverId: number, serverName: string, credentials: SshCredentials): Promise<void> {
    await this.collectDetailed(serverId, serverName, credentials);
  }

  static latest(serverId: number): ServerMetricsPoint | null {
    const row = db.prepare(`
      ${RAW_METRICS_SELECT}
      WHERE server_id = ?
      ORDER BY id DESC
      LIMIT 1
    `).get(serverId) as ServerMetricsPoint | undefined;
    return row ?? null;
  }

  private static rawRows(serverId: number, modifier: string): ServerMetricsPoint[] {
    return db.prepare(`
      ${RAW_METRICS_SELECT}
      WHERE server_id = ? AND recorded_at >= datetime('now', ?)
      ORDER BY id ASC
    `).all(serverId, modifier) as unknown as ServerMetricsPoint[];
  }

  private static rollupRows(serverId: number, bucketSec: number, modifier: string): ServerMetricsPoint[] {
    return db.prepare(`
      ${ROLLUP_METRICS_SELECT}
      WHERE server_id = ? AND bucket_sec = ? AND bucket_start >= unixepoch('now', ?)
      ORDER BY bucket_start ASC
    `).all(serverId, bucketSec, modifier) as unknown as ServerMetricsPoint[];
  }

  static history(serverId: number, range: MetricsRange = '24h'): ServerMetricsHistory {
    const bucketSec = RANGE_ROLLUP_BUCKET[range];
    let granularity = RANGE_GRANULARITY[range];
    let rows: ServerMetricsPoint[];
    if (bucketSec) {
      rows = this.rollupRows(serverId, bucketSec, RANGE_SQL[range]);
      if (rows.length === 0) {
        rows = this.rawRows(serverId, RANGE_SQL[range]);
        granularity = 'raw';
      }
    } else {
      rows = this.rawRows(serverId, RANGE_SQL[range]);
    }

    return {
      range,
      granularity,
      latest: this.latest(serverId),
      points: downsamplePoints(rows, MAX_POINTS),
      summary: computeSummary(rows),
      forecast: this.forecast(serverId),
    };
  }

  static forecast(serverId: number): ServerResourceForecast {
    let rows: ServerMetricsPoint[] = [];
    const sources: Array<() => ServerMetricsPoint[]> = [
      () => this.rollupRows(serverId, 3600, '-30 days'),
      () => this.rollupRows(serverId, 300, '-7 days'),
      () => this.rawRows(serverId, '-30 days'),
    ];
    for (const source of sources) {
      const candidate = source();
      if (candidate.length >= 4) {
        rows = candidate;
        break;
      }
      if (candidate.length > rows.length) rows = candidate;
    }

    return {
      disk: computeResourceForecast(rows.map((point) => ({ recorded_at: point.recorded_at, value: point.disk_percent }))),
      ram: computeResourceForecast(rows.map((point) => ({ recorded_at: point.recorded_at, value: point.ram_percent }))),
      cpu: computeResourceForecast(rows.map((point) => ({ recorded_at: point.recorded_at, value: point.cpu_percent }))),
    };
  }

  static compare(serverIds: number[] = [], range: MetricsRange = '24h'): {
    range: MetricsRange;
    granularity: MetricsGranularity;
    servers: Array<{
      server_id: number;
      server_name: string;
      country: string | null;
      latest: ServerMetricsPoint | null;
      summary: MetricsSummary;
      forecast: ServerResourceForecast;
      points: ServerMetricsPoint[];
    }>;
  } {
    const uniqueIds = [...new Set(serverIds)].filter((id) => Number.isInteger(id) && id > 0);
    const localServers = db.prepare(`
      SELECT id, name, country FROM servers
      WHERE remote_panel_id IS NULL
      ORDER BY id ASC
    `).all() as unknown as Array<Pick<ServerRow, 'id' | 'name' | 'country'>>;
    let rows: Array<Pick<ServerRow, 'id' | 'name' | 'country'>>;
    if (uniqueIds.length > 0) {
      const byId = new Map(localServers.map((row) => [row.id, row]));
      rows = uniqueIds
        .map((id) => byId.get(id))
        .filter((row): row is Pick<ServerRow, 'id' | 'name' | 'country'> => Boolean(row))
        .slice(0, 8);
    } else {
      rows = localServers.slice(0, 6);
    }

    return {
      range,
      granularity: this.granularityFor(range),
      servers: rows.map((server) => {
        const history = this.history(server.id, range);
        return {
          server_id: server.id,
          server_name: server.name,
          country: server.country,
          latest: history.latest,
          summary: history.summary,
          forecast: history.forecast,
          points: history.points,
        };
      }),
    };
  }

  /**
   * Гистерезис + антиспам для уведомлений о перегрузке (попадают в журнал и Telegram).
   */
  static evaluateAlerts(
    serverId: number,
    serverName: string,
    snapshot: Omit<ServerMetricsPoint, 'recorded_at'>,
    nowMs = Date.now(),
  ): void {
    const checks: Array<{
      key: ResourceKey;
      percent: number | null;
      minStreak: number;
      highMessage: () => string;
      okMessage: () => string;
    }> = [
      {
        key: 'cpu',
        percent: snapshot.cpu_percent,
        minStreak: CPU_ALERT_STREAK,
        highMessage: () =>
          `Нода «${serverName}»: высокая нагрузка на ЦП — ${snapshot.cpu_percent}%` +
          (snapshot.cpu_cores ? ` (${snapshot.cpu_cores} яд.` + (snapshot.load_1m !== null ? `, load ${snapshot.load_1m}` : '') + ')' : ''),
        okMessage: () => `Нода «${serverName}»: нагрузка на ЦП вернулась в норму (${snapshot.cpu_percent}%)`,
      },
      {
        key: 'ram',
        percent: snapshot.ram_percent,
        minStreak: 1,
        highMessage: () =>
          `Нода «${serverName}»: высокое потребление ОЗУ — ${snapshot.ram_percent}% (свободно ${formatSize(snapshot.ram_free)} из ${formatSize(snapshot.ram_total)})`,
        okMessage: () =>
          `Нода «${serverName}»: потребление ОЗУ вернулось в норму (${snapshot.ram_percent}%, свободно ${formatSize(snapshot.ram_free)})`,
      },
      {
        key: 'disk',
        percent: snapshot.disk_percent,
        minStreak: 1,
        highMessage: () =>
          `Нода «${serverName}»: диск заполнен на ${snapshot.disk_percent}% (свободно ${formatSize(snapshot.disk_free)} из ${formatSize(snapshot.disk_total)})`,
        okMessage: () =>
          `Нода «${serverName}»: место на диске вернулось в норму (${snapshot.disk_percent}%, свободно ${formatSize(snapshot.disk_free)})`,
      },
    ];

    for (const check of checks) {
      if (check.percent === null) continue;
      const mapKey = `${serverId}:${check.key}`;
      const state = this.alerts.get(mapKey) ?? { active: false, streak: 0, lastAlertAt: 0 };

      if (check.percent >= HIGH_THRESHOLD) {
        state.streak++;
        const dueRemind = state.active && nowMs - state.lastAlertAt >= REMIND_AFTER_MS;
        if ((!state.active && state.streak >= check.minStreak) || dueRemind) {
          state.active = true;
          state.lastAlertAt = nowMs;
          EventService.log('warning', `server.resource.${check.key}`, check.highMessage(), { kind: 'server', id: serverId });
        }
      } else if (check.percent < RECOVER_THRESHOLD) {
        if (state.active) {
          state.active = false;
          state.lastAlertAt = 0;
          EventService.log('info', `server.resource.${check.key}.ok`, check.okMessage(), { kind: 'server', id: serverId });
        }
        state.streak = 0;
      } else {
        // В зоне 80–90%: серию превышений сбрасываем, но активную тревогу держим до < 80%
        state.streak = 0;
      }

      this.alerts.set(mapKey, state);
    }
  }
}
