import { panelEnv } from '../utils/env.js';
import { openIncident, closeIncident } from './incident.service.js';
import dns from 'node:dns/promises';
import net from 'node:net';
import tls from 'node:tls';
import { db, getSetting, setSetting, transaction } from '../db/index.js';
import { HttpError } from '../utils/http.js';
import { assertSafeOutboundHost, outboundFetch } from '../utils/outbound-fetch.js';
import { EventService } from './event.service.js';
import { TelegramService } from './telegram.service.js';
import { LiveService } from './live.service.js';
import { encryptSecret, decryptSecret } from './secrets.service.js';

async function mapLimit<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let idx = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (idx < items.length) {
      const current = items[idx++];
      await fn(current);
    }
  });
  await Promise.all(workers);
}

export type UptimeMonitorType = 'http' | 'tcp' | 'dns';
export type UptimeStatus = 'pending' | 'up' | 'down';

export interface UptimeMonitorRow {
  maintenance_start: string | null;
  maintenance_end: string | null;
  recheck_due: number;
  check_revision: number;
  history_after_id: number;
  id: number;
  name: string;
  component_group: string | null;
  type: UptimeMonitorType;
  target: string;
  port: number | null;
  interval_sec: number;
  timeout_ms: number;
  expected_status: number;
  keyword: string | null;
  check_ssl: number;
  server_id: number | null;
  notify_telegram: number;
  enabled: number;
  status: UptimeStatus;
  last_checked_at: string | null;
  last_latency_ms: number | null;
  last_error: string | null;
  ssl_expires_at: string | null;
  fail_count: number;
  created_at: string;
}

export interface UptimeCheckRow {
  id: number;
  monitor_id: number;
  status: 'up' | 'down';
  latency_ms: number | null;
  error: string | null;
  checked_at: string;
}

export interface UptimeMonitorView extends UptimeMonitorRow {
  uptime_24h: number | null;
  uptime_7d: number | null;
  uptime_30d: number | null;
  avg_latency_24h: number | null;
  ssl_days_remaining: number | null;
  recent_checks: Array<{ status: 'up' | 'down'; latency_ms: number | null; checked_at: string }>;
}

export interface StatusAnnouncement {
  id: number;
  kind: 'announcement' | 'maintenance';
  severity: 'info' | 'warn' | 'bad';
  title: string;
  body: string;
  starts_at: string | null;
  ends_at: string | null;
  active: number;
  created_at: string;
}

export interface StatusAnnouncementInput {
  kind?: 'announcement' | 'maintenance';
  severity?: 'info' | 'warn' | 'bad';
  title?: string;
  body?: string;
  starts_at?: string | null;
  ends_at?: string | null;
  active?: boolean | number;
}

export interface PublicDailyHistoryItem {
  date: string;
  uptime_percent: number | null;
  checks: number;
  down_checks: number;
}

export interface PublicMonitorStatus {
  id: number;
  name: string;
  type: UptimeMonitorType;
  status: UptimeStatus;
  uptime_24h: number | null;
  uptime_30d: number | null;
  last_latency_ms: number | null;
  last_checked_at: string | null;
  recent_checks: Array<{ status: 'up' | 'down'; latency_ms: number | null; checked_at: string }>;
  group: string | null;
  in_maintenance: boolean;
  daily_history: PublicDailyHistoryItem[];
}

export interface PublicStatusGroup {
  name: string;
  status: 'operational' | 'degraded' | 'maintenance' | 'pending';
  monitor_ids: number[];
}

export interface PublicStatus {
  title: string;
  updated_at: string;
  overall_status: 'operational' | 'degraded' | 'pending';
  monitors: PublicMonitorStatus[];
  groups: PublicStatusGroup[];
  announcements: Array<Pick<StatusAnnouncement, 'id' | 'severity' | 'title' | 'body' | 'created_at'>>;
  maintenances: Array<{
    id: number;
    title: string;
    body: string;
    starts_at: string | null;
    ends_at: string | null;
    status: 'active' | 'scheduled';
  }>;
}

export interface UptimeMonitorInput {
  name: string;
  type: UptimeMonitorType;
  target: string;
  component_group?: string | null;
  port?: number | null;
  interval_sec?: number;
  timeout_ms?: number;
  expected_status?: number;
  keyword?: string | null;
  check_ssl?: boolean | number;
  server_id?: number | null;
  notify_telegram?: boolean | number;
  enabled?: boolean | number;
}

export interface UptimeCheckOutcome {
  status: 'up' | 'down';
  latency_ms: number;
  error: string | null;
  ssl_expires_at?: string | null;
}

const revisionFields = {
  name: 'Название', type: 'Тип', target: 'Цель', port: 'Порт', interval_sec: 'Интервал',
  timeout_ms: 'Таймаут', expected_status: 'Код ответа', keyword: 'Ключевое слово',
  check_ssl: 'Сертификат', server_id: 'Сервер', notify_telegram: 'Telegram', enabled: 'Состояние',
  component_group: 'Группа компонентов',
} satisfies Record<keyof UptimeMonitorInput, string>;

function saveRevision(m: UptimeMonitorRow, actor: string, next?: UptimeMonitorRow) {
  const keys = Object.keys(revisionFields) as (keyof UptimeMonitorInput)[];
  const changed = keys.filter(key => !next || next[key] !== m[key]);
  if (!changed.length) return;
  const settings = Object.fromEntries(keys.map(key => [key, m[key]]));
  db.prepare(`INSERT INTO uptime_revisions(monitor_id,name,actor,removed,fields,snapshot)
    VALUES (?,?,?,?,?,?)`).run(m.id, m.name, actor, next ? 0 : 1,
      changed.map(key => revisionFields[key]).join(', '), encryptSecret(JSON.stringify(settings)));
}

const HOST_RE = /^[a-zA-Z0-9._:-]{1,253}$/;
const MAX_BODY_BYTES = 64 * 1024;
const DAY_MS = 86_400_000;
const RETENTION_DAYS = 30;
let lastPruneAt = 0;

function normalizeInput(raw: Partial<UptimeMonitorInput>, existing?: UptimeMonitorRow): UptimeMonitorInput {
  const name = typeof raw.name === 'string' ? raw.name.trim() : existing?.name ?? '';
  if (!name || name.length > 80) {
    throw new HttpError(400, 'Название проверки должно быть от 1 до 80 символов');
  }

  const type = (raw.type ?? existing?.type) as UptimeMonitorType;
  if (type !== 'http' && type !== 'tcp' && type !== 'dns') {
    throw new HttpError(400, 'Тип проверки должен быть http, tcp или dns');
  }

  const target = typeof raw.target === 'string' ? raw.target.trim() : existing?.target ?? '';
  if (!target || target.length > 512) {
    throw new HttpError(400, 'Укажите корректную цель проверки');
  }

  let port: number | null = raw.port !== undefined ? (raw.port === null ? null : Number(raw.port)) : (existing?.port ?? null);
  if (type === 'http') {
    let parsed: URL;
    try {
      parsed = new URL(target);
    } catch {
      throw new HttpError(400, 'Для HTTP-проверки укажите полный URL (http:// или https://)');
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new HttpError(400, 'Поддерживаются только протоколы http:// и https://');
    }
    if (parsed.username || parsed.password) {
      throw new HttpError(400, 'URL проверки не должен содержать логин или пароль');
    }
    port = null;
  } else if (type === 'tcp') {
    if (!HOST_RE.test(target)) {
      throw new HttpError(400, 'Некорректный хост или IP-адрес для TCP-проверки');
    }
    if (!Number.isInteger(port) || (port as number) < 1 || (port as number) > 65535) {
      throw new HttpError(400, 'Для TCP-проверки укажите порт от 1 до 65535');
    }
  } else {
    if (!HOST_RE.test(target)) {
      throw new HttpError(400, 'Некорректное доменное имя для DNS-проверки');
    }
    port = null;
  }

  const intervalSec = raw.interval_sec !== undefined ? Number(raw.interval_sec) : (existing?.interval_sec ?? 60);
  if (!Number.isInteger(intervalSec) || intervalSec < 15 || intervalSec > 3600) {
    throw new HttpError(400, 'Интервал проверки должен быть от 15 до 3600 секунд');
  }

  const timeoutMs = raw.timeout_ms !== undefined ? Number(raw.timeout_ms) : (existing?.timeout_ms ?? 10000);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 30000) {
    throw new HttpError(400, 'Таймаут должен быть от 1000 до 30000 мс');
  }

  const expectedStatus = raw.expected_status !== undefined ? Number(raw.expected_status) : (existing?.expected_status ?? 200);
  if (!Number.isInteger(expectedStatus) || expectedStatus < 100 || expectedStatus > 599) {
    throw new HttpError(400, 'Ожидаемый HTTP-код должен быть от 100 до 599');
  }

  const keywordRaw = raw.keyword !== undefined ? raw.keyword : existing?.keyword;
  const keyword = typeof keywordRaw === 'string' && keywordRaw.trim() ? keywordRaw.trim().slice(0, 200) : null;

  const serverIdRaw = raw.server_id !== undefined ? raw.server_id : existing?.server_id;
  let serverId: number | null = null;
  if (serverIdRaw !== null && serverIdRaw !== undefined) {
    const parsedId = Number(serverIdRaw);
    if (!Number.isInteger(parsedId) || parsedId <= 0) {
      throw new HttpError(400, 'Некорректный ID сервера');
    }
    const exists = db.prepare('SELECT id FROM servers WHERE id = ?').get(parsedId);
    if (!exists) throw new HttpError(404, 'Указанный сервер не найден');
    serverId = parsedId;
  }

  const checkSsl = raw.check_ssl !== undefined ? Boolean(raw.check_ssl) : Boolean(existing?.check_ssl ?? 1);
  const notifyTelegram = raw.notify_telegram !== undefined ? Boolean(raw.notify_telegram) : Boolean(existing?.notify_telegram ?? 1);
  const enabled = raw.enabled !== undefined ? Boolean(raw.enabled) : Boolean(existing?.enabled ?? 1);

  const groupRaw = raw.component_group !== undefined ? raw.component_group : existing?.component_group;
  let componentGroup: string | null = null;
  if (groupRaw !== null && groupRaw !== undefined) {
    if (typeof groupRaw !== 'string') {
      throw new HttpError(400, 'Группа компонента должна быть строкой до 64 символов');
    }
    componentGroup = groupRaw.trim();
    if (componentGroup.length > 64) {
      throw new HttpError(400, 'Группа компонента должна быть не длиннее 64 символов');
    }
    componentGroup ||= null;
  }

  return {
    name,
    type,
    target,
    port,
    interval_sec: intervalSec,
    timeout_ms: timeoutMs,
    expected_status: expectedStatus,
    keyword,
    check_ssl: checkSsl,
    server_id: serverId,
    notify_telegram: notifyTelegram,
    enabled,
    component_group: componentGroup,
  };
}

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})?)?$/;

function validCalendarDate(year: number, month: number, day: number): boolean {
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(0, 0, 0, 0);
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function parseOptionalIsoDate(value: unknown, field: string): string | null {
  if (value === null) return null;
  if (typeof value !== 'string') {
    throw new HttpError(400, `${field} должна быть ISO-датой или null`);
  }
  const text = value.trim();
  const match = ISO_DATE_RE.exec(text);
  if (!match) {
    throw new HttpError(400, `${field} должна быть ISO-датой или null`);
  }
  const [, year, month, day, hour, minute, second] = match;
  if (
    !validCalendarDate(Number(year), Number(month), Number(day))
    || (hour !== undefined && (Number(hour) > 23 || Number(minute) > 59 || Number(second ?? 0) > 59))
  ) {
    throw new HttpError(400, `${field} должна быть ISO-датой или null`);
  }
  const parsed = Date.parse(text);
  if (!Number.isFinite(parsed)) {
    throw new HttpError(400, `${field} должна быть ISO-датой или null`);
  }
  return new Date(parsed).toISOString();
}

function normalizeAnnouncementInput(
  raw: StatusAnnouncementInput,
  existing?: StatusAnnouncement,
): Omit<StatusAnnouncement, 'id' | 'created_at'> {
  const kind = raw.kind !== undefined ? raw.kind : existing?.kind ?? 'announcement';
  if (kind !== 'announcement' && kind !== 'maintenance') {
    throw new HttpError(400, 'Тип записи должен быть announcement или maintenance');
  }
  const severity = raw.severity !== undefined ? raw.severity : existing?.severity ?? 'info';
  if (severity !== 'info' && severity !== 'warn' && severity !== 'bad') {
    throw new HttpError(400, 'Важность должна быть info, warn или bad');
  }

  const titleRaw = raw.title !== undefined ? raw.title : existing?.title;
  const title = typeof titleRaw === 'string' ? titleRaw.trim() : '';
  if (!title || title.length > 160) {
    throw new HttpError(400, 'Заголовок должен быть от 1 до 160 символов');
  }

  const bodyRaw = raw.body !== undefined ? raw.body : existing?.body ?? '';
  if (typeof bodyRaw !== 'string' || bodyRaw.length > 2000) {
    throw new HttpError(400, 'Текст должен быть не длиннее 2000 символов');
  }

  const startsRaw = raw.starts_at !== undefined ? raw.starts_at : existing?.starts_at ?? null;
  const endsRaw = raw.ends_at !== undefined ? raw.ends_at : existing?.ends_at ?? null;
  const startsAt = parseOptionalIsoDate(startsRaw, 'Дата начала');
  const endsAt = parseOptionalIsoDate(endsRaw, 'Дата окончания');
  if (startsAt && endsAt && Date.parse(endsAt) <= Date.parse(startsAt)) {
    throw new HttpError(400, 'Дата окончания должна быть позже даты начала');
  }

  if (raw.active !== undefined && typeof raw.active !== 'boolean' && raw.active !== 0 && raw.active !== 1) {
    throw new HttpError(400, 'Поле active должно быть булевым');
  }
  const active = raw.active !== undefined ? Boolean(raw.active) : existing ? Boolean(existing.active) : true;
  return { kind, severity, title, body: bodyRaw, starts_at: startsAt, ends_at: endsAt, active: active ? 1 : 0 };
}

function inspectTlsExpiry(hostname: string, port: number, timeoutMs: number, address?: string): Promise<string | null> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (value: string | null) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const socket = tls.connect(
      {
        // Подключение идёт на уже проверенный адрес: повторное разрешение имени давало окно DNS rebinding.
        // SNI и проверка сертификата остаются на исходном имени.
        host: address ?? hostname,
        port,
        servername: net.isIP(hostname) ? undefined : hostname,
        rejectUnauthorized: false,
      },
      () => {
        try {
          const cert = socket.getPeerCertificate();
          if (cert && cert.valid_to) {
            const parsed = Date.parse(cert.valid_to);
            if (Number.isFinite(parsed)) {
              socket.destroy();
              done(new Date(parsed).toISOString());
              return;
            }
          }
        } catch {
          // ignore cert parsing errors
        }
        socket.destroy();
        done(null);
      },
    );
    socket.setTimeout(Math.min(timeoutMs, 5000), () => {
      socket.destroy();
      done(null);
    });
    socket.on('error', () => {
      socket.destroy();
      done(null);
    });
  });
}

async function readTextLimited(res: Response, maxBytes: number): Promise<string> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      const take = Math.min(value.byteLength, maxBytes - total);
      chunks.push(value.subarray(0, take));
      total += take;
      if (total >= maxBytes) break;
    }
  } finally {
    reader.cancel().catch(() => {});
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

async function defaultExecuteCheck(monitor: UptimeMonitorRow): Promise<UptimeCheckOutcome> {
  const started = Date.now();
  const allowPrivate = process.env.VITEST === 'true' || process.env.NODE_ENV === 'test' || panelEnv('UPTIME_ALLOW_PRIVATE') === '1';
  try {
    if (monitor.type === 'http') {
      let currentUrl = monitor.target;
      let res: Response | null = null;
      const maxRedirects = 5;
      for (let hop = 0; hop <= maxRedirects; hop++) {
        const attempt = await outboundFetch(currentUrl, {
          method: 'GET',
          redirect: 'manual',
          signal: AbortSignal.timeout(monitor.timeout_ms),
          headers: { 'User-Agent': 'DementiaPanel-Uptime/1.0' },
        }, { allowHttp: true, allowLoopback: allowPrivate, allowPrivate });
        if (attempt.status >= 300 && attempt.status < 400) {
          const location = attempt.headers.get('location');
          attempt.body?.cancel().catch(() => {});
          if (location && hop < maxRedirects) {
            currentUrl = new URL(location, currentUrl).toString();
            continue;
          }
          if (location) {
            return { status: 'down', latency_ms: Date.now() - started, error: 'Слишком много перенаправлений' };
          }
        }
        res = attempt;
        break;
      }
      if (!res) {
        return { status: 'down', latency_ms: Date.now() - started, error: 'Не удалось получить ответ HTTP' };
      }
      const latency = Date.now() - started;

      if (res.status !== monitor.expected_status) {
        res.body?.cancel().catch(() => {});
        return {
          status: 'down',
          latency_ms: latency,
          error: `HTTP ${res.status} (ожидался ${monitor.expected_status})`,
        };
      }

      if (monitor.keyword) {
        const body = await readTextLimited(res, MAX_BODY_BYTES);
        if (!body.includes(monitor.keyword)) {
          return {
            status: 'down',
            latency_ms: latency,
            error: `Ключевое слово «${monitor.keyword}» не найдено в ответе`,
          };
        }
      } else {
        res.body?.cancel().catch(() => {});
      }

      let sslExpiresAt: string | null | undefined;
      if (monitor.check_ssl && currentUrl.startsWith('https://')) {
        const parsed = new URL(currentUrl);
        const port = parsed.port ? Number(parsed.port) : 443;
        // Адрес проверяется тем же классификатором, что и основной запрос, и закрепляется за TLS-соединением
        const ips = await assertSafeOutboundHost(parsed.hostname, { allowLoopback: allowPrivate, allowPrivate });
        sslExpiresAt = await inspectTlsExpiry(parsed.hostname, port, monitor.timeout_ms, ips[0]);
      }

      return { status: 'up', latency_ms: latency, error: null, ssl_expires_at: sslExpiresAt };
    }

    if (monitor.type === 'tcp') {
      const ips = await assertSafeOutboundHost(monitor.target, { allowLoopback: allowPrivate, allowPrivate });
      const port = monitor.port ?? 80;
      await new Promise<void>((resolve, reject) => {
        const socket = net.createConnection({ host: ips[0], port });
        socket.setTimeout(monitor.timeout_ms, () => {
          socket.destroy();
          reject(new Error(`Таймаут подключения (${monitor.timeout_ms} мс)`));
        });
        socket.once('connect', () => {
          socket.destroy();
          resolve();
        });
        socket.once('error', (err) => {
          socket.destroy();
          reject(err);
        });
      });
      return { status: 'up', latency_ms: Date.now() - started, error: null };
    }

    // dns
    await Promise.race([
      dns.lookup(monitor.target),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error(`Таймаут DNS-запроса (${monitor.timeout_ms} мс)`)), monitor.timeout_ms),
      ),
    ]);
    return { status: 'up', latency_ms: Date.now() - started, error: null };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Неизвестная ошибка';
    return { status: 'down', latency_ms: Date.now() - started, error: message.slice(0, 300) };
  }
}

function enrichMonitor(row: UptimeMonitorRow): UptimeMonitorView {
  const nowMs = Date.now();
  const cutoff = (days: number) => new Date(nowMs - days * DAY_MS).toISOString();
  const stats = db.prepare(`
    SELECT AVG(status='up') FILTER (WHERE checked_at >= $day) AS day,
           AVG(status='up') FILTER (WHERE checked_at >= $week) AS week,
           AVG(status='up') AS month,
           AVG(latency_ms) FILTER (WHERE checked_at >= $day AND status='up') AS latency
    FROM uptime_checks WHERE monitor_id=$id AND id > $after AND checked_at >= $month
  `).get({ $id: row.id, $after: row.history_after_id, $day: cutoff(1), $week: cutoff(7), $month: cutoff(30) }) as Record<string, number | null>;
  const pct = (fraction: number | null) => fraction === null ? null : Math.round(fraction * 10000) / 100;
  const recent = db
    .prepare(
      `SELECT status, latency_ms, checked_at
       FROM uptime_checks
       WHERE monitor_id = ? AND id > ?
       ORDER BY id DESC
       LIMIT 30`,
    )
    .all(row.id, row.history_after_id) as Array<{ status: 'up' | 'down'; latency_ms: number | null; checked_at: string }>;

  // Скрываем устаревший срок SSL у записей, где проверка SSL отключена, монитор на паузе или тип не HTTP
  const sslVisible = row.type === 'http' && row.check_ssl === 1 && row.enabled === 1;
  const sslExpiresAt = sslVisible ? row.ssl_expires_at : null;

  let sslDaysRemaining: number | null = null;
  if (sslExpiresAt) {
    const exp = Date.parse(sslExpiresAt);
    if (Number.isFinite(exp)) {
      sslDaysRemaining = Math.floor((exp - nowMs) / DAY_MS);
    }
  }

  return {
    ...row,
    ssl_expires_at: sslExpiresAt,
    uptime_24h: pct(stats.day),
    uptime_7d: pct(stats.week),
    uptime_30d: pct(stats.month),
    avg_latency_24h: stats.latency === null ? null : Math.round(stats.latency),
    ssl_days_remaining: sslDaysRemaining,
    recent_checks: recent.reverse(),
  };
}

function sameHistoryScope(before: UptimeMonitorRow, after: UptimeMonitorRow): boolean {
  return before.type === after.type
    && before.target === after.target
    && before.port === after.port
    && before.expected_status === after.expected_status
    && before.keyword === after.keyword;
}

function sameCheckDefinition(before: UptimeMonitorRow, after: UptimeMonitorRow): boolean {
  return sameHistoryScope(before, after) && before.timeout_ms === after.timeout_ms;
}

function monitorInMaintenance(monitor: UptimeMonitorRow, nowMs: number): boolean {
  if (!monitor.maintenance_start || !monitor.maintenance_end) return false;
  const start = Date.parse(monitor.maintenance_start);
  const end = Date.parse(monitor.maintenance_end);
  return Number.isFinite(start) && Number.isFinite(end) && start <= nowMs && end > nowMs;
}

function dailyHistory(monitorId: number, afterId: number, nowMs = Date.now()): PublicDailyHistoryItem[] {
  const today = new Date(nowMs);
  today.setUTCHours(0, 0, 0, 0);
  const firstMs = today.getTime() - 29 * DAY_MS;
  const firstDate = new Date(firstMs).toISOString().slice(0, 10);
  const rows = db.prepare(`
    SELECT substr(checked_at, 1, 10) AS date,
           COUNT(*) AS checks,
           SUM(CASE WHEN status = 'down' THEN 1 ELSE 0 END) AS down_checks
    FROM uptime_checks
    WHERE monitor_id = ? AND id > ? AND substr(checked_at, 1, 10) >= ?
    GROUP BY substr(checked_at, 1, 10)
  `).all(monitorId, afterId, firstDate) as Array<{ date: string; checks: number; down_checks: number | null }>;
  const byDate = new Map(rows.map((row) => [row.date, row]));

  return Array.from({ length: 30 }, (_, index) => {
    const date = new Date(firstMs + index * DAY_MS).toISOString().slice(0, 10);
    const row = byDate.get(date);
    const checks = row?.checks ?? 0;
    const downChecks = row?.down_checks ?? 0;
    return {
      date,
      uptime_percent: checks ? Math.round(((checks - downChecks) / checks) * 10000) / 100 : null,
      checks,
      down_checks: downChecks,
    };
  });
}

function publicGroupStatus(monitors: PublicMonitorStatus[]): PublicStatusGroup['status'] {
  if (monitors.some((monitor) => monitor.status === 'down' && !monitor.in_maintenance)) return 'degraded';
  if (monitors.some((monitor) => monitor.in_maintenance)) return 'maintenance';
  if (monitors.every((monitor) => monitor.status === 'pending')) return 'pending';
  return 'operational';
}

export class UptimeService {
  /** Переопределяется в тестах для подмены сетевых проверок */
  static executor: (monitor: UptimeMonitorRow) => Promise<UptimeCheckOutcome> = defaultExecuteCheck;

  private static checkChains = new Map<number, Promise<void>>();

  private static enqueueCheck<T>(id: number, fn: () => Promise<T>): Promise<T> {
    const previous = this.checkChains.get(id) ?? Promise.resolve();
    const next = previous.then(fn);
    const stored = next.then(() => undefined, () => undefined);
    this.checkChains.set(id, stored);
    return next.finally(() => {
      if (this.checkChains.get(id) === stored) this.checkChains.delete(id);
    });
  }

  static getSettings(): { status_page_enabled: boolean; status_page_title: string } {
    return {
      status_page_enabled: getSetting('uptime_status_page_enabled') === '1',
      status_page_title: getSetting('uptime_status_page_title') || 'Статус сервисов',
    };
  }

  static saveSettings(input: { status_page_enabled?: boolean; status_page_title?: string }) {
    if (input.status_page_enabled !== undefined) {
      setSetting('uptime_status_page_enabled', input.status_page_enabled ? '1' : '0');
    }
    if (input.status_page_title !== undefined) {
      const title = String(input.status_page_title).trim().slice(0, 80);
      setSetting('uptime_status_page_title', title || 'Статус сервисов');
    }
    return this.getSettings();
  }

  static listAnnouncements(): StatusAnnouncement[] {
    return db.prepare('SELECT * FROM status_announcements ORDER BY id DESC').all() as unknown as StatusAnnouncement[];
  }

  private static getAnnouncementOr404(id: number): StatusAnnouncement {
    const row = db.prepare('SELECT * FROM status_announcements WHERE id = ?').get(id) as StatusAnnouncement | undefined;
    if (!row) throw new HttpError(404, 'Объявление статус-страницы не найдено');
    return row;
  }

  static createAnnouncement(raw: StatusAnnouncementInput): StatusAnnouncement {
    const data = normalizeAnnouncementInput(raw);
    const info = db.prepare(`
      INSERT INTO status_announcements (kind, severity, title, body, starts_at, ends_at, active)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(data.kind, data.severity, data.title, data.body, data.starts_at, data.ends_at, data.active);
    LiveService.notify('uptime');
    return this.getAnnouncementOr404(Number(info.lastInsertRowid));
  }

  static updateAnnouncement(id: number, raw: StatusAnnouncementInput): StatusAnnouncement {
    const existing = this.getAnnouncementOr404(id);
    const data = normalizeAnnouncementInput(raw, existing);
    db.prepare(`
      UPDATE status_announcements
      SET kind = ?, severity = ?, title = ?, body = ?, starts_at = ?, ends_at = ?, active = ?
      WHERE id = ?
    `).run(data.kind, data.severity, data.title, data.body, data.starts_at, data.ends_at, data.active, id);
    LiveService.notify('uptime');
    return this.getAnnouncementOr404(id);
  }

  static deleteAnnouncement(id: number): void {
    this.getAnnouncementOr404(id);
    db.prepare('DELETE FROM status_announcements WHERE id = ?').run(id);
    LiveService.notify('uptime');
  }

  static list(): UptimeMonitorView[] {
    const rows = db.prepare('SELECT * FROM uptime_monitors ORDER BY id ASC').all() as unknown as UptimeMonitorRow[];
    return rows.map(enrichMonitor);
  }

  static getOr404(id: number): UptimeMonitorRow {
    const row = db.prepare('SELECT * FROM uptime_monitors WHERE id = ?').get(id) as unknown as UptimeMonitorRow | undefined;
    if (!row) throw new HttpError(404, 'Проверка мониторинга не найдена');
    return row;
  }

  static create(raw: UptimeMonitorInput): UptimeMonitorView {
    const data = normalizeInput(raw);
    const info = db
      .prepare(
        `INSERT INTO uptime_monitors (name, type, target, port, interval_sec, timeout_ms, expected_status, keyword, check_ssl, server_id, notify_telegram, enabled, component_group)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        data.name,
        data.type,
        data.target,
        data.port ?? null,
        data.interval_sec ?? 60,
        data.timeout_ms ?? 10000,
        data.expected_status ?? 200,
        data.keyword ?? null,
        data.check_ssl ? 1 : 0,
        data.server_id ?? null,
        data.notify_telegram ? 1 : 0,
        data.enabled ? 1 : 0,
        data.component_group ?? null,
      );
    const created = this.getOr404(Number(info.lastInsertRowid));
    LiveService.notify('uptime');
    return enrichMonitor(created);
  }

  static update(id: number, raw: Partial<UptimeMonitorInput>, actor = 'Система'): UptimeMonitorView {
    const existing = this.getOr404(id);
    const data = normalizeInput(raw, existing);
    const keepSslExpiry = data.type === 'http'
      && data.check_ssl
      && data.enabled
      && Boolean(existing.check_ssl)
      && Boolean(existing.enabled)
      && data.type === existing.type
      && data.target === existing.target;
    const sslExpiresAt = keepSslExpiry ? existing.ssl_expires_at : null;
    transaction(() => {
      db.prepare(
        `UPDATE uptime_monitors
         SET name = ?, type = ?, target = ?, port = ?, interval_sec = ?, timeout_ms = ?,
             expected_status = ?, keyword = ?, check_ssl = ?, server_id = ?, notify_telegram = ?, enabled = ?, ssl_expires_at = ?, component_group = ?
         WHERE id = ?`,
      ).run(
        data.name,
        data.type,
        data.target,
        data.port ?? null,
        data.interval_sec ?? 60,
        data.timeout_ms ?? 10000,
        data.expected_status ?? 200,
        data.keyword ?? null,
        data.check_ssl ? 1 : 0,
        data.server_id ?? null,
        data.notify_telegram ? 1 : 0,
        data.enabled ? 1 : 0,
        sslExpiresAt,
        data.component_group ?? null,
        id,
      );
      const updated = this.getOr404(id);
      saveRevision(existing, actor, updated);
      if (!sameCheckDefinition(existing, updated) || existing.enabled !== updated.enabled) {
        db.prepare('UPDATE uptime_monitors SET check_revision=check_revision+1 WHERE id=?').run(id);
      }
      if (!sameHistoryScope(existing, updated)) {
        closeIncident(id, 'changed');
        db.prepare(`UPDATE uptime_monitors SET status='pending',last_checked_at=NULL,last_error=NULL,
          history_after_id=(SELECT COALESCE(MAX(id),0) FROM uptime_checks),
          last_latency_ms=NULL,fail_count=0,maintenance_start=NULL,maintenance_end=NULL,recheck_due=0 WHERE id=?`).run(id);
      }
    });
    EventService.log('info', 'uptime.changed', 'Изменены настройки проверки', { kind: 'uptime', id }, { silent: true });
    const updated = this.getOr404(id);
    LiveService.notify('uptime');
    return enrichMonitor(updated);
  }

  static maintenance(id: number, input: { start?: string; minutes?: number } | null): UptimeMonitorView {
    const m = this.getOr404(id);
    const now = Date.now();
    let start = null;
    let end = null;
    if (input !== null) {
      const time = input.start === undefined ? now : typeof input.start === 'string' ? Date.parse(input.start) : NaN;
      const minutes = input.minutes;
      if ((input.start !== undefined && (typeof input.start !== 'string' || !input.start.includes('T')))
          || !Number.isFinite(time) || time < now - 60000 || time > now + 365 * 86400000
          || !minutes || !Number.isInteger(minutes) || minutes < 1 || minutes > 10080) {
        throw new HttpError(400, 'Укажите начало в ближайший год и длительность от 1 до 10080 минут');
      }
      start = new Date(Math.max(time, now)).toISOString();
      end = new Date(Math.max(time, now) + minutes * 60000).toISOString();
    }
    const due = m.recheck_due + (m.maintenance_start && Date.parse(m.maintenance_start) <= now ? 1 : 0);
    db.prepare('UPDATE uptime_monitors SET maintenance_start=?, maintenance_end=?, recheck_due=? WHERE id=?')
      .run(start, end, due, id);
    EventService.log('info', input ? 'uptime.scheduled' : 'uptime.cancelled',
      input ? 'Назначено обслуживание' : 'Обслуживание отменено', { kind: 'uptime', id }, { silent: true });
    LiveService.notify('uptime');
    return enrichMonitor(this.getOr404(id));
  }

  static revisions(removed: boolean) {
    return db.prepare(`SELECT id,monitor_id,name,actor,removed,fields,created_at FROM uptime_revisions
      WHERE removed=? AND created_at >= datetime('now','-30 days')
        AND (removed=1 OR EXISTS (SELECT 1 FROM uptime_monitors WHERE id=uptime_revisions.monitor_id))
      ORDER BY id DESC LIMIT 100`).all(removed ? 1 : 0);
  }

  static restoreRevision(revisionId: number, actor: string) {
    return transaction(() => {
      const entry = db.prepare(`SELECT monitor_id,removed,snapshot FROM uptime_revisions
        WHERE id=? AND created_at >= datetime('now','-30 days')`).get(revisionId) as
        { monitor_id: number; removed: number; snapshot: string } | undefined;
      if (!entry) throw new HttpError(404, 'Версия недоступна или срок хранения истёк');
      const input = JSON.parse(decryptSecret(entry.snapshot)!) as UptimeMonitorInput;
      if (input.server_id && !db.prepare('SELECT 1 FROM servers WHERE id=?').get(input.server_id)) input.server_id = null;
      if (!entry.removed) return this.update(entry.monitor_id, input, actor);
      const restored = this.create({ ...input, enabled: false });
      db.prepare('DELETE FROM uptime_revisions WHERE id=?').run(revisionId);
      EventService.log('info', 'uptime.restored', 'Проверка восстановлена на паузе', { kind: 'uptime', id: restored.id }, { silent: true });
      return restored;
    });
  }

  static remove(id: number, actor = 'Система'): void {
    const monitor = this.getOr404(id);
    transaction(() => {
      saveRevision(monitor, actor);
      closeIncident(id, 'deleted');
      db.prepare('DELETE FROM uptime_monitors WHERE id = ?').run(id);
    });
    LiveService.notify('uptime');
  }

  static getChecks(id: number, limit = 100): UptimeCheckRow[] {
    const monitor = this.getOr404(id);
    const safeLimit = Math.max(1, Math.min(500, Math.floor(limit)));
    return db
      .prepare('SELECT * FROM uptime_checks WHERE monitor_id = ? AND id > ? ORDER BY id DESC LIMIT ?')
      .all(id, monitor.history_after_id, safeLimit) as unknown as UptimeCheckRow[];
  }

  static async checkOne(id: number, manual = false): Promise<UptimeMonitorView> {
    return this.enqueueCheck(id, () => this.performCheck(id, manual));
  }

  private static async performCheck(id: number, manual: boolean): Promise<UptimeMonitorView> {
    const monitor = this.getOr404(id);
    if (!manual && !monitor.enabled) return enrichMonitor(monitor);
    const startedAt = new Date().toISOString();
    const outcome = await this.executor(monitor);
    // Пока шла проверка, монитор могли изменить или удалить — перечитываем актуальную строку
    const fresh = db.prepare('SELECT * FROM uptime_monitors WHERE id = ?').get(id) as unknown as UptimeMonitorRow | undefined;
    if (!fresh) throw new HttpError(404, 'Проверка мониторинга не найдена');
    if (monitor.check_revision !== fresh.check_revision || !sameCheckDefinition(monitor, fresh)) return enrichMonitor(fresh);
    const nowIso = new Date().toISOString();

    const expired = !!fresh.maintenance_end && fresh.maintenance_end <= nowIso;
    // Проверка, начавшаяся до конца окна, не заменяет контрольный запрос после работ.
    const crossed = expired && startedAt < fresh.maintenance_end!;
    // Отмена во время запроса оставляет результат в истории, но требует нового опроса.
    const cancelledDuringCheck = fresh.recheck_due !== monitor.recheck_due;
    const silent = cancelledDuringCheck || (!!fresh.maintenance_start && fresh.maintenance_start <= nowIso && (!expired || crossed));
    const followUp = expired || (!!fresh.recheck_due && !cancelledDuringCheck);
    const entity = { kind: 'uptime', id };
    const prevStatus = fresh.status;
    const nextFailCount = outcome.status === 'down' ? fresh.fail_count + 1 : 0;
    let nextStatus: UptimeStatus = outcome.status;
    // При автоматическом опросе переводим в down со 2-й неудачи подряд (убирает ложные срабатывания)
    if (!manual && outcome.status === 'down' && prevStatus === 'up' && nextFailCount < 2) {
      nextStatus = 'up';
    }

    // Срок SSL применяем только если за время проверки не отключили check_ssl, не поставили паузу и не сменили цель/тип
    const sslMatchesCurrent =
      monitor.type === 'http'
      && fresh.type === 'http'
      && Boolean(fresh.check_ssl)
      && Boolean(fresh.enabled)
      && fresh.target === monitor.target;
    const sslExpiresAt = sslMatchesCurrent ? (outcome.ssl_expires_at ?? null) : null;

    transaction(() => {
      db.prepare(
        `INSERT INTO uptime_checks (monitor_id, status, latency_ms, error, checked_at)
         VALUES (?, ?, ?, ?, ?)`,
      ).run(id, outcome.status, outcome.latency_ms, outcome.error, nowIso);

      db.prepare(
        `UPDATE uptime_monitors
         SET status = ?, last_checked_at = ?, last_latency_ms = ?, last_error = ?, ssl_expires_at = ?, fail_count = ?
         WHERE id = ?`,
      ).run(nextStatus, nowIso, outcome.latency_ms, outcome.error, sslExpiresAt ?? null, nextFailCount, id);
      if (expired && !crossed) db.prepare('UPDATE uptime_monitors SET maintenance_start=NULL,maintenance_end=NULL WHERE id=?').run(id);
      if (fresh.recheck_due && !cancelledDuringCheck) db.prepare('UPDATE uptime_monitors SET recheck_due=0 WHERE id=?').run(id);
      if (prevStatus !== 'down' && nextStatus === 'down') openIncident(fresh, nowIso, silent);
      if (prevStatus === 'down' && nextStatus === 'up') closeIncident(id, 'recovered', nowIso);
    });

    if ((prevStatus !== 'down' || followUp) && nextStatus === 'down') {
      const msg = `Мониторинг «${fresh.name}» недоступен${outcome.error ? `: ${outcome.error}` : ''}`;
      EventService.log('error', 'uptime.down', msg, entity, { silent });
      if (!silent && fresh.notify_telegram) {
        await TelegramService.notify(`🔴 ${msg}`);
      }
    } else if (prevStatus === 'down' && nextStatus === 'up') {
      const msg = `Мониторинг «${fresh.name}» восстановился (${outcome.latency_ms} мс)`;
      EventService.log('info', 'uptime.up', msg, entity, { silent });
      if (!silent && fresh.notify_telegram) {
        await TelegramService.notify(`🟢 ${msg}`);
      }
    }

    LiveService.notify('uptime');
    return enrichMonitor(this.getOr404(id));
  }

  static pruneOldChecks(nowMs = Date.now()): void {
    db.prepare("DELETE FROM uptime_revisions WHERE created_at < datetime('now','-30 days')").run();
    const cutoffIso = new Date(nowMs - RETENTION_DAYS * DAY_MS).toISOString();
    db.prepare(
      'DELETE FROM uptime_checks WHERE monitor_id IN (SELECT id FROM uptime_monitors) AND checked_at < ?',
    ).run(cutoffIso);
  }

  static async runDueChecks(): Promise<number> {
    const rows = db.prepare('SELECT * FROM uptime_monitors WHERE enabled = 1').all() as unknown as UptimeMonitorRow[];
    const now = Date.now();
    const due = rows.filter((m) => {
      if (this.checkChains.has(m.id)) return false;
      if (m.recheck_due || (m.maintenance_end && Date.parse(m.maintenance_end) <= now) || !m.last_checked_at) return true;
      const last = Date.parse(m.last_checked_at);
      if (!Number.isFinite(last)) return true;
      return now - last >= m.interval_sec * 1000;
    });

    if (due.length > 0) {
      await mapLimit(due, 5, async (m) => {
        try {
          await this.checkOne(m.id, false);
        } catch (err) {
          console.error(`[UPTIME] Ошибка проверки #${m.id}:`, err);
        }
      });
    }

    if (now - lastPruneAt > 3_600_000) {
      lastPruneAt = now;
      this.pruneOldChecks(now);
    }

    return due.length;
  }

  /** Публичная статус-страница без утечки внутренних URL, IP, ключевых слов и текстов ошибок */
  static getPublicStatus(): PublicStatus | null {
    const settings = this.getSettings();
    if (!settings.status_page_enabled) return null;
    const nowMs = Date.now();
    const rows = this.list().filter((m) => m.enabled === 1);
    const hasDown = rows.some((m) => m.status === 'down');
    const allPending = rows.length > 0 && rows.every((m) => m.status === 'pending');
    const monitors: PublicMonitorStatus[] = rows.map((m) => ({
      id: m.id,
      name: m.name,
      type: m.type,
      status: m.status,
      uptime_24h: m.uptime_24h,
      uptime_30d: m.uptime_30d,
      last_latency_ms: m.last_latency_ms,
      last_checked_at: m.last_checked_at,
      recent_checks: m.recent_checks,
      group: m.component_group ?? null,
      in_maintenance: monitorInMaintenance(m, nowMs),
      daily_history: dailyHistory(m.id, m.history_after_id, nowMs),
    }));

    const grouped = new Map<string, PublicMonitorStatus[]>();
    for (const monitor of monitors) {
      const name = monitor.group ?? 'Основные сервисы';
      const list = grouped.get(name) ?? [];
      list.push(monitor);
      grouped.set(name, list);
    }
    const groups = Array.from(grouped, ([name, items]) => ({
      name,
      status: publicGroupStatus(items),
      monitor_ids: items.map((monitor) => monitor.id),
    }));

    const activeRows = (db.prepare(`
      SELECT * FROM status_announcements
      WHERE active = 1
      ORDER BY id DESC
    `).all() as unknown as StatusAnnouncement[]).filter((row) => {
      if (!row.ends_at) return true;
      const end = Date.parse(row.ends_at);
      return !Number.isFinite(end) || end >= nowMs;
    });

    return {
      title: settings.status_page_title,
      updated_at: new Date(nowMs).toISOString(),
      overall_status: hasDown ? 'degraded' : allPending ? 'pending' : 'operational',
      monitors,
      groups,
      announcements: activeRows
        .filter((row) => row.kind === 'announcement')
        .map((row) => ({
          id: row.id,
          severity: row.severity,
          title: row.title,
          body: row.body,
          created_at: row.created_at,
        })),
      maintenances: activeRows
        .filter((row) => row.kind === 'maintenance')
        .map((row) => ({
          id: row.id,
          title: row.title,
          body: row.body,
          starts_at: row.starts_at,
          ends_at: row.ends_at,
          status: row.starts_at && Date.parse(row.starts_at) > nowMs ? 'scheduled' as const : 'active' as const,
        })),
    };
  }
}
