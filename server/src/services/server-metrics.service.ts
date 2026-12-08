import { db } from '../db/index.js';
import { SshService, type SshCredentials } from './ssh.service.js';
import { EventService } from './event.service.js';

export type MetricsRange = '1h' | '6h' | '24h' | '7d';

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
  recorded_at: string;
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
};

const MAX_POINTS = 120;
const RETENTION_SQL = '-7 days';
const PRUNE_EVERY = 50;

export const HIGH_THRESHOLD = 90;
export const RECOVER_THRESHOLD = 80;
const REMIND_AFTER_MS = 6 * 60 * 60 * 1000;
const CPU_ALERT_STREAK = 2;

/**
 * Команда чтения метрик с ноды без sudo и без сторонних пакетов:
 * /proc/stat (CPU), /proc/loadavg (LA 1m), nproc (ядра), /proc/meminfo (ОЗУ), df -B1 -P / (ПЗУ).
 */
export const METRICS_COMMAND = [
  "awk '/^cpu / {print \"CPU\", $2,$3,$4,$5,$6,$7,$8,$9}' /proc/stat 2>/dev/null",
  "awk '{print \"LOAD\", $1}' /proc/loadavg 2>/dev/null",
  "nproc 2>/dev/null | awk '{print \"CORES\", $1}'",
  "awk '/^MemTotal:|^MemAvailable:|^MemFree:|^Buffers:|^Cached:/ {gsub(/:/, \"\", $1); print \"MEM\", $1, $2}' /proc/meminfo 2>/dev/null",
  "df -B1 -P / 2>/dev/null | awk 'NR==2 {print \"DISK\", $2, $3, $4}'",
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
    return value === '1h' || value === '6h' || value === '24h' || value === '7d';
  }

  static prune(): void {
    db.prepare(`DELETE FROM server_metrics WHERE recorded_at < datetime('now', ?)`).run(RETENTION_SQL);
    this.insertsSincePrune = 0;
  }

  /**
   * Записывает снимок метрик в БД и проверяет пороги уведомлений.
   */
  static record(serverId: number, serverName: string, snapshot: Omit<ServerMetricsPoint, 'recorded_at'>, nowMs = Date.now()): void {
    db.prepare(`
      INSERT INTO server_metrics (
        server_id, cpu_percent, load_1m, cpu_cores,
        ram_total, ram_used, ram_free, ram_percent,
        disk_total, disk_used, disk_free, disk_percent
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
    );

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
      SELECT cpu_percent, load_1m, cpu_cores,
             ram_total, ram_used, ram_free, ram_percent,
             disk_total, disk_used, disk_free, disk_percent,
             recorded_at
      FROM server_metrics
      WHERE server_id = ?
      ORDER BY id DESC
      LIMIT 1
    `).get(serverId) as ServerMetricsPoint | undefined;
    return row ?? null;
  }

  static history(serverId: number, range: MetricsRange = '24h'): { range: MetricsRange; latest: ServerMetricsPoint | null; points: ServerMetricsPoint[] } {
    const rows = db.prepare(`
      SELECT cpu_percent, load_1m, cpu_cores,
             ram_total, ram_used, ram_free, ram_percent,
             disk_total, disk_used, disk_free, disk_percent,
             recorded_at
      FROM server_metrics
      WHERE server_id = ? AND recorded_at >= datetime('now', ?)
      ORDER BY id ASC
    `).all(serverId, RANGE_SQL[range]) as unknown as ServerMetricsPoint[];

    const latest = rows.length > 0 ? rows[rows.length - 1] : this.latest(serverId);
    return {
      range,
      latest,
      points: downsamplePoints(rows, MAX_POINTS),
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
