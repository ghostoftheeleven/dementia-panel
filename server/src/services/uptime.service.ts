import dns from 'node:dns/promises';
import net from 'node:net';
import tls from 'node:tls';
import { db, getSetting, setSetting, transaction } from '../db/index.js';
import { HttpError } from '../utils/http.js';
import { assertSafeOutboundHost, assertSafeOutboundUrl } from '../utils/outbound-fetch.js';
import { EventService } from './event.service.js';
import { TelegramService } from './telegram.service.js';
import { LiveService } from './live.service.js';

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
  id: number;
  name: string;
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

export interface UptimeMonitorInput {
  name: string;
  type: UptimeMonitorType;
  target: string;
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
  };
}

function inspectTlsExpiry(hostname: string, port: number, timeoutMs: number): Promise<string | null> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (value: string | null) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const socket = tls.connect(
      {
        host: hostname,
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
  const allowPrivate = process.env.VITEST === 'true' || process.env.NODE_ENV === 'test' || process.env.DEMENTIA_UPTIME_ALLOW_PRIVATE === '1';
  try {
    if (monitor.type === 'http') {
      let currentUrl = monitor.target;
      let res: Response | null = null;
      const maxRedirects = 5;
      for (let hop = 0; hop <= maxRedirects; hop++) {
        await assertSafeOutboundUrl(currentUrl, { allowHttp: true, allowLoopback: allowPrivate, allowPrivate });
        const attempt = await fetch(currentUrl, {
          method: 'GET',
          redirect: 'manual',
          signal: AbortSignal.timeout(monitor.timeout_ms),
          headers: { 'User-Agent': 'DementiaPanel-Uptime/1.0' },
        });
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
        sslExpiresAt = await inspectTlsExpiry(parsed.hostname, port, monitor.timeout_ms);
      }

      return { status: 'up', latency_ms: latency, error: null, ssl_expires_at: sslExpiresAt };
    }

    if (monitor.type === 'tcp') {
      await assertSafeOutboundHost(monitor.target, { allowLoopback: allowPrivate, allowPrivate });
      const port = monitor.port ?? 80;
      await new Promise<void>((resolve, reject) => {
        const socket = net.createConnection({ host: monitor.target, port });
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

function calcUptimePct(monitorId: number, windowMs: number, nowMs: number): { pct: number | null; avgLatency: number | null } {
  const sinceIso = new Date(nowMs - windowMs).toISOString();
  const row = db
    .prepare(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN status = 'up' THEN 1 ELSE 0 END) AS up_count,
              AVG(CASE WHEN status = 'up' THEN latency_ms END) AS avg_ms
       FROM uptime_checks
       WHERE monitor_id = ? AND checked_at >= ?`,
    )
    .get(monitorId, sinceIso) as { total: number; up_count: number | null; avg_ms: number | null };

  if (!row || row.total === 0) return { pct: null, avgLatency: null };
  const pct = Math.round(((row.up_count ?? 0) / row.total) * 10000) / 100;
  const avgLatency = row.avg_ms !== null ? Math.round(row.avg_ms) : null;
  return { pct, avgLatency };
}

function enrichMonitor(row: UptimeMonitorRow): UptimeMonitorView {
  const nowMs = Date.now();
  const s24 = calcUptimePct(row.id, DAY_MS, nowMs);
  const s7 = calcUptimePct(row.id, 7 * DAY_MS, nowMs);
  const s30 = calcUptimePct(row.id, 30 * DAY_MS, nowMs);
  const recent = db
    .prepare(
      `SELECT status, latency_ms, checked_at
       FROM uptime_checks
       WHERE monitor_id = ?
       ORDER BY id DESC
       LIMIT 30`,
    )
    .all(row.id) as Array<{ status: 'up' | 'down'; latency_ms: number | null; checked_at: string }>;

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
    uptime_24h: s24.pct,
    uptime_7d: s7.pct,
    uptime_30d: s30.pct,
    avg_latency_24h: s24.avgLatency,
    ssl_days_remaining: sslDaysRemaining,
    recent_checks: recent.reverse(),
  };
}

function sameCheckDefinition(before: UptimeMonitorRow, after: UptimeMonitorRow): boolean {
  return before.type === after.type
    && before.target === after.target
    && before.port === after.port
    && before.timeout_ms === after.timeout_ms
    && before.expected_status === after.expected_status
    && before.keyword === after.keyword;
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
        `INSERT INTO uptime_monitors (name, type, target, port, interval_sec, timeout_ms, expected_status, keyword, check_ssl, server_id, notify_telegram, enabled)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
      );
    const created = this.getOr404(Number(info.lastInsertRowid));
    LiveService.notify('uptime');
    return enrichMonitor(created);
  }

  static update(id: number, raw: Partial<UptimeMonitorInput>): UptimeMonitorView {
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
    db.prepare(
      `UPDATE uptime_monitors
       SET name = ?, type = ?, target = ?, port = ?, interval_sec = ?, timeout_ms = ?,
           expected_status = ?, keyword = ?, check_ssl = ?, server_id = ?, notify_telegram = ?, enabled = ?, ssl_expires_at = ?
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
      id,
    );
    const updated = this.getOr404(id);
    LiveService.notify('uptime');
    return enrichMonitor(updated);
  }

  static remove(id: number): void {
    this.getOr404(id);
    db.prepare('DELETE FROM uptime_monitors WHERE id = ?').run(id);
    LiveService.notify('uptime');
  }

  static getChecks(id: number, limit = 100): UptimeCheckRow[] {
    this.getOr404(id);
    const safeLimit = Math.max(1, Math.min(500, Math.floor(limit)));
    return db
      .prepare('SELECT * FROM uptime_checks WHERE monitor_id = ? ORDER BY id DESC LIMIT ?')
      .all(id, safeLimit) as unknown as UptimeCheckRow[];
  }

  static async checkOne(id: number, manual = false): Promise<UptimeMonitorView> {
    return this.enqueueCheck(id, () => this.performCheck(id, manual));
  }

  private static async performCheck(id: number, manual: boolean): Promise<UptimeMonitorView> {
    const monitor = this.getOr404(id);
    const outcome = await this.executor(monitor);
    // Пока шла проверка, монитор могли изменить или удалить — перечитываем актуальную строку
    const fresh = db.prepare('SELECT * FROM uptime_monitors WHERE id = ?').get(id) as unknown as UptimeMonitorRow | undefined;
    if (!fresh) throw new HttpError(404, 'Проверка мониторинга не найдена');
    if (!sameCheckDefinition(monitor, fresh)) return enrichMonitor(fresh);
    const nowIso = new Date().toISOString();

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
    });

    if (prevStatus !== 'down' && nextStatus === 'down') {
      const msg = `Мониторинг «${fresh.name}» недоступен${outcome.error ? `: ${outcome.error}` : ''}`;
      EventService.log('error', 'uptime.down', msg);
      if (fresh.notify_telegram) {
        await TelegramService.notify(`🔴 ${msg}`);
      }
    } else if (prevStatus === 'down' && nextStatus === 'up') {
      const msg = `Мониторинг «${fresh.name}» восстановился (${outcome.latency_ms} мс)`;
      EventService.log('info', 'uptime.up', msg);
      if (fresh.notify_telegram) {
        await TelegramService.notify(`🟢 ${msg}`);
      }
    }

    LiveService.notify('uptime');
    return enrichMonitor(this.getOr404(id));
  }

  static pruneOldChecks(nowMs = Date.now()): void {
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
      if (!m.last_checked_at) return true;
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

  /** Публичная статус-страница без утечки внутренних URL, IP и текстов ошибок */
  static getPublicStatus() {
    const settings = this.getSettings();
    if (!settings.status_page_enabled) return null;
    const monitors = this.list().filter((m) => m.enabled === 1);
    const hasDown = monitors.some((m) => m.status === 'down');
    const allPending = monitors.length > 0 && monitors.every((m) => m.status === 'pending');
    return {
      title: settings.status_page_title,
      updated_at: new Date().toISOString(),
      overall_status: hasDown ? 'degraded' : allPending ? 'pending' : 'operational',
      monitors: monitors.map((m) => ({
        id: m.id,
        name: m.name,
        type: m.type,
        status: m.status,
        uptime_24h: m.uptime_24h,
        uptime_30d: m.uptime_30d,
        last_latency_ms: m.last_latency_ms,
        last_checked_at: m.last_checked_at,
        recent_checks: m.recent_checks,
      })),
    };
  }
}
