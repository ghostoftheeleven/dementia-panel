import { insertServer } from './helpers/db.js';
import { TelegramService } from '../src/services/telegram.service.js';
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { db, initDatabase } from '../src/db/index.js';
import { startTestServer } from './test-app.js';
import { createAdminApi } from './helpers/api.js';
import { UptimeService, type UptimeCheckOutcome, type UptimeMonitorRow } from '../src/services/uptime.service.js';
import { registerPublicStatusRoutes } from '../src/services/status-page.js';

const DAY_MS = 86_400_000;

function insertUptimeCheck(monitorId: number, status: 'up' | 'down', checkedAt: string, latencyMs = 20): void {
  db.prepare(
    'INSERT INTO uptime_checks (monitor_id, status, latency_ms, error, checked_at) VALUES (?, ?, ?, NULL, ?)',
  ).run(monitorId, status, latencyMs, checkedAt);
}

describe('Встроенный Uptime-мониторинг', () => {
  let env: Awaited<ReturnType<typeof startTestServer>>;
  let api: ReturnType<typeof createAdminApi>['api'];
  let originalExecutor: (m: UptimeMonitorRow) => Promise<UptimeCheckOutcome>;
  let statusServer: http.Server;
  let statusBaseUrl: string;

  beforeAll(async () => {
    initDatabase();
    env = await startTestServer();
    ({ api } = createAdminApi(env, 'uptime_admin'));
    originalExecutor = UptimeService.executor;

    const statusApp = express();
    registerPublicStatusRoutes(statusApp);
    statusServer = http.createServer(statusApp);
    await new Promise<void>((resolve) => statusServer.listen(0, '127.0.0.1', resolve));
    statusBaseUrl = `http://127.0.0.1:${(statusServer.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    UptimeService.executor = originalExecutor;
    await new Promise<void>((resolve, reject) => statusServer.close((err) => err ? reject(err) : resolve()));
    await env.close();
  });

  const statusRequest = (path: string) => fetch(`${statusBaseUrl}${path}`);

  beforeEach(() => {
    UptimeService.executor = originalExecutor;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('создаёт, обновляет, проверяет и удаляет HTTP/TCP/DNS мониторы, считает аптайм и историю', async () => {
    const bad = await api('/api/uptime', 'POST', { name: 'Bad', type: 'http', target: 'ftp://example.com' });
    expect(bad.status).toBe(400);

    const badTcp = await api('/api/uptime', 'POST', { name: 'Bad TCP', type: 'tcp', target: '1.1.1.1' });
    expect(badTcp.status).toBe(400);

    const created = await api('/api/uptime', 'POST', {
      name: 'Основной сайт',
      type: 'http',
      target: 'https://example.com/health',
      interval_sec: 60,
      expected_status: 200,
    });
    expect(created.status).toBe(201);
    const id = created.body.id;

    UptimeService.executor = async () => ({
      status: 'up',
      latency_ms: 42,
      error: null,
      ssl_expires_at: new Date(Date.now() + 20 * 86_400_000).toISOString(),
    });

    const check1 = await api(`/api/uptime/${id}/check`, 'POST');
    expect(check1.status).toBe(200);
    expect(check1.body.status).toBe('up');
    expect(check1.body.last_latency_ms).toBe(42);
    expect(check1.body.uptime_24h).toBe(100);
    expect(check1.body.ssl_days_remaining).toBeGreaterThanOrEqual(19);
    expect(check1.body.recent_checks).toHaveLength(1);

    UptimeService.executor = async () => ({
      status: 'down',
      latency_ms: 1500,
      error: 'HTTP 503 (ожидался 200)',
    });

    const check2 = await api(`/api/uptime/${id}/check`, 'POST');
    expect(check2.status).toBe(200);
    expect(check2.body.status).toBe('down');
    expect(check2.body.uptime_24h).toBe(50);

    const history = await api(`/api/uptime/${id}/checks`);
    expect(history.status).toBe(200);
    expect(history.body).toHaveLength(2);

    const updated = await api(`/api/uptime/${id}`, 'PUT', { name: 'Сайт (обновлён)', enabled: false });
    expect(updated.status).toBe(200);
    expect(updated.body.name).toBe('Сайт (обновлён)');
    expect(updated.body.enabled).toBe(0);

    const del = await api(`/api/uptime/${id}`, 'DELETE');
    expect(del.status).toBe(200);
  });

  it('публичная статус-страница отключена по умолчанию и не раскрывает внутренние URL и ошибки', async () => {
    const offRes = await env.request('/api/uptime/public');
    expect(offRes.status).toBe(404);

    const created = await api('/api/uptime', 'POST', {
      name: 'Внутренний API',
      type: 'http',
      target: 'http://10.0.0.5:8080/secret-health',
    });
    const id = created.body.id;

    UptimeService.executor = async () => ({
      status: 'down',
      latency_ms: 100,
      error: 'connect ECONNREFUSED 10.0.0.5:8080',
    });
    await api(`/api/uptime/${id}/check`, 'POST');

    const enable = await api('/api/uptime/settings', 'PUT', {
      status_page_enabled: true,
      status_page_title: 'Статус инфраструктуры',
    });
    expect(enable.status).toBe(200);
    expect(enable.body.status_page_enabled).toBe(true);

    const pubRes = await env.request('/api/uptime/public');
    expect(pubRes.status).toBe(200);
    const pub = await pubRes.json() as any;
    expect(pub.title).toBe('Статус инфраструктуры');
    expect(pub.overall_status).toBe('degraded');
    expect(pub.monitors).toHaveLength(1);
    expect(pub.monitors[0].name).toBe('Внутренний API');
    expect(pub.monitors[0].target).toBeUndefined();
    expect(pub.monitors[0].last_error).toBeUndefined();

    await api(`/api/uptime/${id}`, 'DELETE');
  });

  it('сохраняет component_group, группирует публичный статус и восстанавливает группу из версии', async () => {
    UptimeService.saveSettings({ status_page_enabled: true, status_page_title: 'Статус групп' });
    const first = await api('/api/uptime', 'POST', {
      name: 'API ядра',
      type: 'http',
      target: 'https://core.example/health',
      component_group: '  Ядро  ',
    });
    expect(first.status).toBe(201);
    expect(first.body.component_group).toBe('Ядро');
    const second = await api('/api/uptime', 'POST', {
      name: 'Прочее',
      type: 'dns',
      target: 'example.com',
    });
    expect(second.status).toBe(201);

    const tooLong = await api(`/api/uptime/${first.body.id}`, 'PUT', { component_group: 'x'.repeat(65) });
    expect(tooLong.status).toBe(400);
    const blank = await api(`/api/uptime/${first.body.id}`, 'PUT', { component_group: '   ' });
    expect(blank.status).toBe(200);
    expect(blank.body.component_group).toBeNull();
    const groupedAgain = await api(`/api/uptime/${first.body.id}`, 'PUT', { component_group: 'Ядро' });
    expect(groupedAgain.body.component_group).toBe('Ядро');

    const pubRes = await env.request('/api/uptime/public');
    expect(pubRes.status).toBe(200);
    const pub = await pubRes.json() as any;
    expect(pub.monitors.find((item: any) => item.id === first.body.id).group).toBe('Ядро');
    expect(pub.monitors.find((item: any) => item.id === second.body.id).group).toBeNull();
    expect(pub.groups).toContainEqual(expect.objectContaining({ name: 'Ядро', monitor_ids: [first.body.id] }));
    expect(pub.groups).toContainEqual(expect.objectContaining({ name: 'Основные сервисы', monitor_ids: [second.body.id] }));

    const revisions = await api('/api/uptime/revisions');
    expect(revisions.body[0].fields).toContain('Группа компонентов');
    const restored = await api(`/api/uptime/revisions/${revisions.body[0].id}/restore`, 'POST');
    expect(restored.status).toBe(200);
    expect(restored.body.component_group).toBeNull();

    await api(`/api/uptime/${first.body.id}`, 'DELETE');
    await api(`/api/uptime/${second.body.id}`, 'DELETE');
  });

  it('отдаёт в публичном статусе daily_history ровно за 30 дней UTC', async () => {
    UptimeService.saveSettings({ status_page_enabled: true, status_page_title: 'История доступности' });
    const monitor = UptimeService.create({
      name: 'История',
      type: 'tcp',
      target: '198.51.100.30',
      port: 443,
    });
    const utcDate = (daysAgo: number) => {
      const date = new Date();
      date.setUTCHours(0, 0, 0, 0);
      date.setUTCDate(date.getUTCDate() - daysAgo);
      return date.toISOString().slice(0, 10);
    };
    const today = utcDate(0);
    const yesterday = utcDate(1);
    insertUptimeCheck(monitor.id, 'up', `${today}T01:00:00.000Z`, 20);
    insertUptimeCheck(monitor.id, 'down', `${today}T02:00:00.000Z`, 900);
    insertUptimeCheck(monitor.id, 'up', `${yesterday} 12:00:00`, 30);

    const pubRes = await env.request('/api/uptime/public');
    const pub = await pubRes.json() as any;
    const item = pub.monitors.find((entry: any) => entry.id === monitor.id);
    expect(item.daily_history).toHaveLength(30);
    expect(item.daily_history[0].date).toBe(utcDate(29));
    expect(item.daily_history.at(-1).date).toBe(today);
    expect(item.daily_history.at(-1)).toMatchObject({ uptime_percent: 50, checks: 2, down_checks: 1 });
    expect(item.daily_history.at(-2)).toMatchObject({ uptime_percent: 100, checks: 1, down_checks: 0 });
    expect(item.daily_history[0]).toMatchObject({ uptime_percent: null, checks: 0, down_checks: 0 });

    UptimeService.remove(monitor.id);
  });

  it('выполняет CRUD объявлений и плановых работ с валидацией и публикует только активные', async () => {
    db.prepare('DELETE FROM status_announcements').run();
    UptimeService.saveSettings({ status_page_enabled: true, status_page_title: 'Объявления' });
    const futureStart = new Date(Date.now() + 2 * 3600_000).toISOString();
    const futureEnd = new Date(Date.now() + 4 * 3600_000).toISOString();

    try {
      expect((await api('/api/uptime/announcements', 'POST', { kind: 'incident', title: 'Неверный тип' })).status).toBe(400);
      expect((await api('/api/uptime/announcements', 'POST', { title: '' })).status).toBe(400);
      expect((await api('/api/uptime/announcements', 'POST', {
        title: 'Неверные даты',
        kind: 'maintenance',
        starts_at: futureEnd,
        ends_at: futureStart,
      })).status).toBe(400);
      expect((await api('/api/uptime/announcements', 'POST', {
        title: 'Несуществующая дата',
        kind: 'maintenance',
        starts_at: '2026-02-30T10:00:00.000Z',
        ends_at: '2026-03-01T10:00:00.000Z',
      })).status).toBe(400);

      const announcement = await api('/api/uptime/announcements', 'POST', {
        severity: 'warn',
        title: 'Возможны перебои',
        body: 'Наблюдаем нестабильность upstream',
      });
      expect(announcement.status).toBe(201);
      expect(announcement.body).toMatchObject({ kind: 'announcement', severity: 'warn', active: 1 });

      const maintenance = await api('/api/uptime/announcements', 'POST', {
        kind: 'maintenance',
        title: 'Обновление ядра',
        body: 'Кратковременная недоступность компонентов',
        starts_at: futureStart,
        ends_at: futureEnd,
      });
      expect(maintenance.status).toBe(201);

      const expired = await api('/api/uptime/announcements', 'POST', {
        kind: 'maintenance',
        title: 'Прошедшие работы',
        ends_at: new Date(Date.now() - 3600_000).toISOString(),
      });
      const inactive = await api('/api/uptime/announcements', 'POST', {
        title: 'Скрытое объявление',
        active: false,
      });
      expect(expired.status).toBe(201);
      expect(inactive.status).toBe(201);

      const list = await api('/api/uptime/announcements');
      expect(list.status).toBe(200);
      expect(list.body).toHaveLength(4);

      const pub = await (await env.request('/api/uptime/public')).json() as any;
      expect(pub.announcements.map((item: any) => item.id)).toContain(announcement.body.id);
      expect(pub.announcements.map((item: any) => item.id)).not.toContain(inactive.body.id);
      expect(pub.maintenances).toContainEqual(expect.objectContaining({ id: maintenance.body.id, status: 'scheduled' }));
      expect(pub.maintenances.map((item: any) => item.id)).not.toContain(expired.body.id);
      expect(pub.maintenances.map((item: any) => item.id)).not.toContain(inactive.body.id);

      const patched = await api(`/api/uptime/announcements/${announcement.body.id}`, 'PATCH', {
        title: 'Перебои устранены',
        active: false,
      });
      expect(patched.status).toBe(200);
      expect(patched.body).toMatchObject({ title: 'Перебои устранены', active: 0 });
      expect((await api(`/api/uptime/announcements/${announcement.body.id}`, 'PATCH', { severity: 'critical' })).status).toBe(400);

      const pubAfterPatch = await (await env.request('/api/uptime/public')).json() as any;
      expect(pubAfterPatch.announcements.map((item: any) => item.id)).not.toContain(announcement.body.id);

      expect((await api(`/api/uptime/announcements/${announcement.body.id}`, 'DELETE')).status).toBe(200);
      expect((await api(`/api/uptime/announcements/${announcement.body.id}`, 'DELETE')).status).toBe(404);
    } finally {
      db.prepare('DELETE FROM status_announcements').run();
    }
  });

  it('отдаёт /status как экранированный HTML и RSS 2.0 без утечки URL, ошибок и ключевых слов', async () => {
    db.prepare('DELETE FROM status_announcements').run();
    UptimeService.saveSettings({ status_page_enabled: false, status_page_title: 'Статус выключен' });
    expect((await statusRequest('/status')).status).toBe(404);
    expect((await statusRequest('/api/uptime/public.rss')).status).toBe(404);

    const monitor = UptimeService.create({
      name: '<img src=x onerror=alert(1)>',
      type: 'http',
      target: 'http://10.0.0.5:8080/secret-health',
      keyword: 'secret-keyword',
    });
    let announcementId: number | null = null;
    try {
      db.prepare("UPDATE uptime_monitors SET status='down', last_error=? WHERE id=?").run(
        'connect ECONNREFUSED 10.0.0.5:8080',
        monitor.id,
      );
      const announcement = UptimeService.createAnnouncement({
        severity: 'bad',
        title: '<script>alert("announcement")</script>',
        body: 'Публичное описание инцидента',
      });
      announcementId = announcement.id;
      UptimeService.saveSettings({ status_page_enabled: true, status_page_title: '<script>alert("title")</script>' });

      const htmlRes = await statusRequest('/status');
      expect(htmlRes.status).toBe(200);
      expect(htmlRes.headers.get('content-type')).toContain('text/html; charset=utf-8');
      expect(htmlRes.headers.get('cache-control')).toBe('no-cache');
      const html = await htmlRes.text();
      expect(html).toContain('&lt;script&gt;');
      expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
      expect(html).not.toContain('<script>alert');
      expect(html).not.toContain('10.0.0.5');
      expect(html).not.toContain('secret-health');
      expect(html).not.toContain('secret-keyword');
      expect(html).not.toContain('ECONNREFUSED');
      expect(html).toContain('/api/uptime/public.rss');
      expect(html).toContain('30 дней назад');

      const rssRes = await statusRequest('/api/uptime/public.rss');
      expect(rssRes.status).toBe(200);
      expect(rssRes.headers.get('content-type')).toContain('application/rss+xml; charset=utf-8');
      expect(rssRes.headers.get('cache-control')).toBe('no-cache');
      const rss = await rssRes.text();
      expect(rss.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
      expect(rss).toContain('<rss version="2.0">');
      expect(rss).toContain('&lt;script&gt;');
      expect(rss).not.toContain('<script>alert');
      expect(rss).not.toContain('10.0.0.5');
      expect(rss).not.toContain('secret-health');
      expect(rss).not.toContain('secret-keyword');
      expect(rss).not.toContain('ECONNREFUSED');
    } finally {
      if (announcementId) UptimeService.deleteAnnouncement(announcementId);
      UptimeService.remove(monitor.id);
      UptimeService.saveSettings({ status_page_enabled: false, status_page_title: 'Статус сервисов' });
    }
  });

  it('отклоняет URL с логином/паролем (userinfo) и блокирует приватные/metadata адреса через outbound-fetch', async () => {
    const withCreds = await api('/api/uptime', 'POST', {
      name: 'Creds URL',
      type: 'http',
      target: 'https://user:pass@example.com/health',
    });
    expect(withCreds.status).toBe(400);

    const { assertSafeOutboundUrl, assertSafeOutboundHost } = await import('../src/utils/outbound-fetch.js');
    await expect(assertSafeOutboundUrl('http://169.254.169.254/latest/meta-data/', { allowHttp: true })).rejects.toThrow(/запрещён/i);
    await expect(assertSafeOutboundUrl('http://127.0.0.1:3001/api/health', { allowHttp: true })).rejects.toThrow(/loopback/i);
    await expect(assertSafeOutboundHost('10.0.0.1')).rejects.toThrow(/запрещён/i);
    await expect(assertSafeOutboundHost('::ffff:127.0.0.1')).rejects.toThrow(/loopback/i);
  });

  it('читает все периоды одним агрегатом и учитывает задержку только успешных ответов', () => {
    const monitor = UptimeService.create({name: 'Окна', type: 'tcp', target: '192.0.2.1', port: 80, enabled: false});
    expect(monitor.uptime_24h).toBeNull();
    insertUptimeCheck(monitor.id, 'up', new Date().toISOString(), 25);
    insertUptimeCheck(monitor.id, 'down', new Date().toISOString(), 900);
    const spy = vi.spyOn(db, 'prepare');
    try {
      const rows = UptimeService.list();
      expect(rows.find(r => r.id === monitor.id)).toMatchObject({ uptime_24h: 50, avg_latency_24h: 25 });
      expect(spy.mock.calls.filter(([sql]) => sql.includes('AVG('))).toHaveLength(rows.length);
    } finally {
      spy.mockRestore();
      UptimeService.remove(monitor.id);
    }
  });

  it('учитывает проверки точно на ISO-границах 24ч/7д/30д и отбрасывает более старые', () => {
    vi.useFakeTimers();
    try {
      const nowMs = Date.now();
      const windows = [
        { label: '24ч', windowMs: DAY_MS, key: 'uptime_24h' },
        { label: '7д', windowMs: 7 * DAY_MS, key: 'uptime_7d' },
        { label: '30д', windowMs: 30 * DAY_MS, key: 'uptime_30d' },
      ] as const;

      for (const window of windows) {
        const monitor = UptimeService.create({
          name: `Граница ${window.label}`,
          type: 'tcp',
          target: '198.51.100.10',
          port: 443,
          enabled: false,
        });
        insertUptimeCheck(monitor.id, 'up', new Date(nowMs - window.windowMs).toISOString());
        insertUptimeCheck(monitor.id, 'down', new Date(nowMs - window.windowMs - 1).toISOString());

        const view = UptimeService.list().find((item) => item.id === monitor.id);
        expect(view?.[window.key]).toBe(100);
        UptimeService.remove(monitor.id);
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('очистка истории удаляет только проверки старше ISO-границы 30 дней', () => {
    const monitor = UptimeService.create({
      name: 'Очистка истории',
      type: 'tcp',
      target: '198.51.100.11',
      port: 443,
      enabled: false,
    });
    const nowMs = Date.UTC(2030, 0, 15, 12, 0, 0);
    const cutoffIso = new Date(nowMs - 30 * DAY_MS).toISOString();
    const newerIso = new Date(nowMs - DAY_MS).toISOString();
    insertUptimeCheck(monitor.id, 'down', new Date(nowMs - 30 * DAY_MS - 1).toISOString());
    insertUptimeCheck(monitor.id, 'up', cutoffIso);
    insertUptimeCheck(monitor.id, 'up', newerIso);

    UptimeService.pruneOldChecks(nowMs);

    const rows = db
      .prepare('SELECT checked_at FROM uptime_checks WHERE monitor_id = ? ORDER BY checked_at ASC')
      .all(monitor.id) as Array<{ checked_at: string }>;
    expect(rows.map((row) => row.checked_at)).toEqual([cutoffIso, newerIso]);
    UptimeService.remove(monitor.id);
  });

  it('очищает срок SSL при паузе, выключении проверки SSL, смене цели или типа и без свежего результата', async () => {
    const monitor = UptimeService.create({
      name: 'SSL-срок',
      type: 'http',
      target: 'https://one.example/health',
    });
    const expiry = new Date(Date.now() + 20 * DAY_MS).toISOString();

    UptimeService.executor = async () => ({ status: 'up', latency_ms: 30, error: null, ssl_expires_at: expiry });
    let view = await UptimeService.checkOne(monitor.id, true);
    expect(view.ssl_expires_at).toBe(expiry);
    view = UptimeService.update(monitor.id, { name: 'SSL-срок обновлён' });
    expect(view.ssl_expires_at).toBe(expiry);

    UptimeService.executor = async () => ({ status: 'up', latency_ms: 31, error: null });
    view = await UptimeService.checkOne(monitor.id, true);
    expect(view.ssl_expires_at).toBeNull();
    expect(view.ssl_days_remaining).toBeNull();

    UptimeService.executor = async () => ({ status: 'up', latency_ms: 30, error: null, ssl_expires_at: expiry });
    view = await UptimeService.checkOne(monitor.id, true);
    expect(view.ssl_expires_at).toBe(expiry);

    view = UptimeService.update(monitor.id, { enabled: false });
    expect(view.ssl_expires_at).toBeNull();
    view = UptimeService.update(monitor.id, { enabled: true });
    expect(view.ssl_expires_at).toBeNull();
    view = await UptimeService.checkOne(monitor.id, true);
    expect(view.ssl_expires_at).toBe(expiry);

    view = UptimeService.update(monitor.id, { check_ssl: false });
    expect(view.ssl_expires_at).toBeNull();

    view = UptimeService.update(monitor.id, { check_ssl: true });
    expect(view.ssl_expires_at).toBeNull();
    view = await UptimeService.checkOne(monitor.id, true);
    expect(view.ssl_expires_at).toBe(expiry);

    view = UptimeService.update(monitor.id, { target: 'https://two.example/health' });
    expect(view.ssl_expires_at).toBeNull();

    view = await UptimeService.checkOne(monitor.id, true);
    expect(view.ssl_expires_at).toBe(expiry);

    view = UptimeService.update(monitor.id, { type: 'tcp', target: 'example.com', port: 443 });
    expect(view.ssl_expires_at).toBeNull();

    UptimeService.remove(monitor.id);
  });

  it('не выполняет проверки одного монитора параллельно и применяет их результаты по порядку', async () => {
    const monitor = UptimeService.create({
      name: 'Гонка проверок',
      type: 'tcp',
      target: '198.51.100.20',
      port: 443,
    });
    const resolvers: Array<(outcome: UptimeCheckOutcome) => void> = [];
    let active = 0;
    let maxActive = 0;
    UptimeService.executor = () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      return new Promise<UptimeCheckOutcome>((resolve) => {
        resolvers.push((outcome) => {
          active -= 1;
          resolve(outcome);
        });
      });
    };

    const first = UptimeService.checkOne(monitor.id, true);
    const second = UptimeService.checkOne(monitor.id, true);
    const third = UptimeService.checkOne(monitor.id, true);
    await vi.waitFor(() => expect(resolvers).toHaveLength(1));
    expect(maxActive).toBe(1);

    resolvers[0]({ status: 'down', latency_ms: 100, error: 'первая проверка' });
    expect((await first).status).toBe('down');
    await vi.waitFor(() => expect(resolvers).toHaveLength(2));
    expect(maxActive).toBe(1);

    resolvers[1]({ status: 'down', latency_ms: 90, error: 'вторая проверка' });
    const secondView = await second;
    expect(secondView.status).toBe('down');
    expect(secondView.fail_count).toBe(2);
    await vi.waitFor(() => expect(resolvers).toHaveLength(3));
    expect(maxActive).toBe(1);

    resolvers[2]({ status: 'up', latency_ms: 20, error: null });
    const view = await third;
    expect(view.status).toBe('up');
    expect(view.fail_count).toBe(0);
    expect(view.recent_checks.map((check) => check.status)).toEqual(['down', 'down', 'up']);

    UptimeService.remove(monitor.id);
  });

  it('не применяет результат проверки, если во время неё изменили цель монитора', async () => {
    const monitor = UptimeService.create({
      name: 'Устаревший результат',
      type: 'http',
      target: 'https://one.example/health',
    });
    let release!: () => void;
    UptimeService.executor = () =>
      new Promise<UptimeCheckOutcome>((resolve) => {
        release = () => resolve({ status: 'up', latency_ms: 30, error: null });
      });

    const pending = UptimeService.checkOne(monitor.id, true);
    await vi.waitFor(() => expect(release).toBeDefined());
    UptimeService.update(monitor.id, { target: 'https://two.example/health' });
    release();
    const view = await pending;

    expect(view.target).toBe('https://two.example/health');
    expect(view.status).toBe('pending');
    expect(view.last_checked_at).toBeNull();
    expect(view.last_latency_ms).toBeNull();
    expect(UptimeService.getChecks(monitor.id)).toHaveLength(0);

    UptimeService.remove(monitor.id);
  });

  it('фоновый обход не запускает автоматическую проверку, пока ручная ещё выполняется', async () => {
    const monitor = UptimeService.create({
      name: 'Ручная проверка выполняется',
      type: 'tcp',
      target: '198.51.100.21',
      port: 443,
      interval_sec: 15,
    });
    let calls = 0;
    let releaseFirst!: () => void;
    UptimeService.executor = () => {
      calls += 1;
      if (calls > 1) return Promise.resolve({ status: 'up', latency_ms: 10, error: null });
      return new Promise<UptimeCheckOutcome>((resolve) => {
        releaseFirst = () => resolve({ status: 'up', latency_ms: 20, error: null });
      });
    };

    const pending = UptimeService.checkOne(monitor.id, true);
    await vi.waitFor(() => expect(calls).toBe(1));
    expect(await UptimeService.runDueChecks()).toBe(0);
    expect(calls).toBe(1);

    releaseFirst();
    await pending;
    UptimeService.remove(monitor.id);
  });

  it('не применяет SSL из проверки, если во время неё отключили check_ssl, поставили паузу или сменили цель', async () => {
    const monitor = UptimeService.create({
      name: 'Гонка SSL',
      type: 'http',
      target: 'https://race.example/health',
    });
    const expiry = new Date(Date.now() + 20 * DAY_MS).toISOString();

    const runRace = async (mutate: () => void) => {
      UptimeService.update(monitor.id, {
        type: 'http',
        target: 'https://race.example/health',
        port: null,
        check_ssl: true,
        enabled: true,
      });
      let started!: () => void;
      const startedPromise = new Promise<void>((resolve) => { started = resolve; });
      let release!: () => void;
      UptimeService.executor = () => {
        started();
        return new Promise<UptimeCheckOutcome>((resolve) => {
          release = () => resolve({ status: 'up', latency_ms: 30, error: null, ssl_expires_at: expiry });
        });
      };
      const pending = UptimeService.checkOne(monitor.id, true);
      await startedPromise;
      mutate();
      release();
      const view = await pending;
      expect(view.ssl_expires_at).toBeNull();
      expect(view.ssl_days_remaining).toBeNull();
      const raw = db.prepare('SELECT ssl_expires_at FROM uptime_monitors WHERE id = ?').get(monitor.id) as {
        ssl_expires_at: string | null;
      };
      expect(raw.ssl_expires_at).toBeNull();
    };

    // Контроль: без изменений во время проверки срок SSL сохраняется
    let controlStarted!: () => void;
    const controlStartedPromise = new Promise<void>((resolve) => { controlStarted = resolve; });
    let releaseControl!: () => void;
    UptimeService.executor = () => {
      controlStarted();
      return new Promise<UptimeCheckOutcome>((resolve) => {
        releaseControl = () => resolve({ status: 'up', latency_ms: 30, error: null, ssl_expires_at: expiry });
      });
    };
    const control = UptimeService.checkOne(monitor.id, true);
    await controlStartedPromise;
    releaseControl();
    expect((await control).ssl_expires_at).toBe(expiry);

    await runRace(() => UptimeService.update(monitor.id, { check_ssl: false }));
    await runRace(() => UptimeService.update(monitor.id, { enabled: false }));
    await runRace(() => UptimeService.update(monitor.id, { target: 'https://other.example/health' }));

    UptimeService.remove(monitor.id);
  });

  it('скрывает при чтении устаревший срок SSL у уже отключённых записей', () => {
    const monitor = UptimeService.create({
      name: 'Старый SSL',
      type: 'http',
      target: 'https://legacy.example/health',
      enabled: false,
      check_ssl: false,
    });
    // Имитируем запись, оставшуюся со времён до очистки ssl_expires_at при обновлении
    db.prepare('UPDATE uptime_monitors SET ssl_expires_at = ? WHERE id = ?').run(
      new Date(Date.now() + 20 * DAY_MS).toISOString(),
      monitor.id,
    );

    const view = UptimeService.list().find((item) => item.id === monitor.id);
    expect(view?.ssl_expires_at).toBeNull();
    expect(view?.ssl_days_remaining).toBeNull();

    UptimeService.remove(monitor.id);
  });
  it('сохраняет один инцидент, подавляет обе рассылки и повторно проверяет после окна', async () => {
    const m = UptimeService.create({ name: 'Сайт', type: 'http', target: 'https://example.com/private', interval_sec: 3600 });
    const url = '/api/uptime/' + m.id;
    const notify = vi.spyOn(TelegramService, 'notify').mockResolvedValue(true);
    const deliver = vi.spyOn(TelegramService, 'deliverEvent').mockResolvedValue(undefined);
    try {
      expect((await api(url + '/maintenance', 'PUT', { minutes: 10081 })).status).toBe(400);
      expect((await api(url + '/maintenance', 'PUT', { minutes: 2 })).status).toBe(200);
      UptimeService.executor = async () => ({ status: 'down', latency_ms: 3, error: 'private' });
      await UptimeService.checkOne(m.id);
      await UptimeService.checkOne(m.id);
      expect(notify).not.toHaveBeenCalled();
      expect(deliver).not.toHaveBeenCalled();
      const open = await api('/api/uptime/incidents?open=1');
      const incident = open.body.items[0];
      expect(incident).toMatchObject({ monitor_id: m.id, maintenance: 1, closed_at: null });
      db.prepare("UPDATE uptime_monitors SET maintenance_end='2000-01-01T00:00:00.000Z' WHERE id=?").run(m.id);
      await UptimeService.runDueChecks();
      expect(notify.mock.calls.filter(([s]) => s.includes('«Сайт»'))).toHaveLength(1);
      expect(deliver).toHaveBeenCalled();
      UptimeService.executor = async () => ({ status: 'up', latency_ms: 1, error: null });
      await UptimeService.checkOne(m.id);
      const history = await api('/api/uptime/incidents');
      expect(history.body.items[0]).toMatchObject({ id: incident.id, reason: 'recovered' });
      const timeline = await api('/api/uptime/incidents/' + incident.id);
      expect(timeline.status).toBe(200);
      expect(timeline.body).toContainEqual(expect.objectContaining({ kind: 'check', state: 'down' }));
      expect(JSON.stringify(timeline.body)).not.toContain('private');
    } finally {
      notify.mockRestore();
      deliver.mockRestore();
      UptimeService.remove(m.id);
    }
  });

  it('откатывает настройки без выдачи снимка и однократно восстанавливает удалённую проверку на паузе', async () => {
    const m = UptimeService.create({ name: 'Версия', type: 'http', target: 'https://example.com/private-path', keyword: 'only-in-snapshot' });
    const path = '/api/uptime/revisions';
    await api(`/api/uptime/${m.id}`, 'PUT', { name: 'Другая', interval_sec: 120 });
    const revision = (await api(path)).body[0];
    expect(revision.actor).toBe('uptime_admin');
    expect(revision.fields).toContain('Интервал');
    expect(JSON.stringify(revision)).not.toContain('private-path');
    expect(db.prepare('SELECT snapshot FROM uptime_revisions WHERE id=?').get(revision.id)?.snapshot).not.toContain('only-in-snapshot');
    expect((await api(`${path}/${revision.id}/restore`, 'POST')).body.name).toBe('Версия');
    await api(`/api/uptime/${m.id}`, 'DELETE');
    const trash = (await api(`${path}?trash=1`)).body[0];
    const url = `${path}/${trash.id}/restore`;
    const restored = (await api(url, 'POST')).body;
    expect(restored).toMatchObject({ name: 'Версия', enabled: 0, keyword: 'only-in-snapshot' });
    expect(restored.id).not.toBe(m.id);
    expect((await api(url, 'POST')).status).toBe(404);
    UptimeService.remove(restored.id);
    db.prepare(`UPDATE uptime_revisions SET created_at=datetime('now','-31 days') WHERE monitor_id=?`).run(restored.id);
    expect(UptimeService.revisions(true).some(r => r.monitor_id === restored.id)).toBe(false);
  });

  it('после отмены во время запроса выполняет ещё один опрос без ожидания интервала', async () => {
    const m = UptimeService.create({ name: 'Окно', type: 'dns', target: 'example.com', interval_sec: 3600 });
    UptimeService.maintenance(m.id, { minutes: 2 });
    let calls = 0;
    UptimeService.executor = async monitor => {
      if (monitor.id === m.id && ++calls === 1) UptimeService.maintenance(m.id, null);
      return { status: 'up', latency_ms: 1, error: null };
    };
    await UptimeService.checkOne(m.id);
    await UptimeService.runDueChecks();
    await UptimeService.runDueChecks();
    expect(calls).toBe(2);
    UptimeService.remove(m.id);
  });

  it('отменяет будущее окно и сохраняет причину закрытия при удалении', async () => {
    const m = UptimeService.create({ name: 'DNS', type: 'dns', target: 'example.com' });
    UptimeService.maintenance(m.id, { start: new Date(Date.now() + 60000).toISOString(), minutes: 5 });
    expect((await api('/api/uptime/' + m.id + '/maintenance', 'DELETE')).body.maintenance_start).toBeNull();
    UptimeService.executor = async () => ({ status: 'down', latency_ms: 1, error: null });
    await UptimeService.checkOne(m.id);
    UptimeService.remove(m.id);
    expect((await api('/api/uptime/incidents')).body.items[0]).toMatchObject({ maintenance: 0, reason: 'deleted' });
  });

  it('не считает запрос из окна контрольным и закрывает сбой при смене цели', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const m = UptimeService.create({ name: 'Проверка', type: 'dns', target: 'example.com' });
    UptimeService.maintenance(m.id, { minutes: 1 });
    UptimeService.executor = async () => {
      vi.setSystemTime(Date.now() + 61000);
      return { status: 'down', latency_ms: 1, error: null };
    };
    expect((await UptimeService.checkOne(m.id)).maintenance_end).toBeTruthy();
    expect((await UptimeService.checkOne(m.id)).maintenance_end).toBeNull();
    expect(UptimeService.update(m.id, { target: 'example.org' }).status).toBe('pending');
    expect(db.prepare('SELECT reason FROM uptime_incidents WHERE monitor_id=?').get(m.id)).toEqual({ reason: 'changed' });
    UptimeService.remove(m.id);
  });

  it('включает в шкалу только связанные события и задания без их содержимого', async () => {
    const server = insertServer();
    const m = UptimeService.create({ name: 'DNS', type: 'dns', target: 'example.com', server_id: server });
    const job = db.prepare("INSERT INTO sync_jobs(actor,created_at) VALUES ('private',?)").run(new Date().toISOString());
    db.prepare("INSERT INTO sync_items(job_id,server_id,state,error) VALUES (?,?,'failed','private')").run(job.lastInsertRowid, server);
    const event = db.prepare("INSERT INTO events(level,type,message,entity_kind,entity_id) VALUES ('info',?,'private','server',?)");
    event.run('server.updated', String(server));
    event.run('server.deleted', String(server + 1));
    UptimeService.executor = async () => ({ status: 'down', latency_ms: 1, error: null });
    await UptimeService.checkOne(m.id);
    const id = (await api('/api/uptime/incidents')).body.items[0].id;
    const timeline = (await api('/api/uptime/incidents/' + id)).body;
    expect(timeline).toContainEqual(expect.objectContaining({ kind: 'event', state: 'server.updated' }));
    expect(timeline).toContainEqual(expect.objectContaining({ kind: 'sync', state: 'failed' }));
    expect(JSON.stringify(timeline)).not.toMatch(/private|server.deleted/);
    UptimeService.remove(m.id);
  });


  it('смена тайм-аута отменяет старый опрос, сохраняя обслуживание, историю и инцидент', async () => {
    const m = UptimeService.create({ name: 'Тайм-аут', type: 'http', target: 'https://example.com', notify_telegram: true });
    const notify = vi.spyOn(TelegramService, 'notify').mockResolvedValue(true);
    try {
      const window = UptimeService.maintenance(m.id, { minutes: 30 });
      const down = async () => ({ status: 'down' as const, latency_ms: 1, error: null });
      UptimeService.executor = down;
      await UptimeService.checkOne(m.id);
      UptimeService.executor = async () => {
        UptimeService.update(m.id, { timeout_ms: 15000 });
        UptimeService.update(m.id, { timeout_ms: m.timeout_ms });
        return { status: 'up', latency_ms: 1, error: null };
      };
      expect(await UptimeService.checkOne(m.id)).toMatchObject({ status: 'down', maintenance_end: window.maintenance_end });
      UptimeService.executor = down;
      await UptimeService.checkOne(m.id);
      expect(UptimeService.getChecks(m.id).map(c => c.status)).toEqual(['down', 'down']);
      expect(db.prepare('SELECT reason FROM uptime_incidents WHERE monitor_id=?').all(m.id)).toEqual([{ reason: null }]);
      expect(notify).not.toHaveBeenCalled();
    } finally {
      notify.mockRestore();
      UptimeService.remove(m.id);
    }
  });

  it('хронология инцидента ограничена проверками одной цели даже в одну миллисекунду', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const m = UptimeService.create({ name: 'Цели', type: 'dns', target: 'a.example', notify_telegram: false });
    try {
      UptimeService.executor = async row => ({
        status: row.target === 'b.example' ? 'down' : 'up', latency_ms: 1, error: null,
      });
      await UptimeService.checkOne(m.id);
      UptimeService.update(m.id, { target: 'b.example' });
      await UptimeService.checkOne(m.id);
      const id = db.prepare('SELECT id FROM uptime_incidents WHERE monitor_id=?').get(m.id)!.id;
      const checks = async () => (await api('/api/uptime/incidents/' + id)).body
        .filter((e: { kind: string }) => e.kind === 'check').map((e: { state: string }) => e.state);
      expect(await checks()).toEqual(['down']);
      UptimeService.update(m.id, { target: 'c.example' });
      await UptimeService.checkOne(m.id);
      expect(await checks()).toEqual(['down']);
    } finally {
      UptimeService.remove(m.id);
    }
  });

  it('пауза и быстрое возобновление отменяют начатый опрос', async () => {
    const m = UptimeService.create({ name: 'Пауза', type: 'dns', target: 'example.com', notify_telegram: true });
    const notify = vi.spyOn(TelegramService, 'notify').mockResolvedValue(undefined);
    try {
      for (const resume of [true, false]) {
        UptimeService.executor = async () => {
          UptimeService.update(m.id, { enabled: false });
          if (resume) UptimeService.update(m.id, { enabled: true });
          return { status: 'down', error: null, latency_ms: 10 };
        };
        expect((await UptimeService.checkOne(m.id)).status).toBe('pending');
        expect(UptimeService.getChecks(m.id)).toHaveLength(0);
        expect(notify).not.toHaveBeenCalled();
      }
    } finally {
      notify.mockRestore();
      UptimeService.remove(m.id);
    }
  });

  it('после смены цели статистика начинается заново, старые записи остаются в БД', () => {
    const m = UptimeService.create({ name: 'Новая цель', type: 'dns', target: 'example.com' });
    const previous = UptimeService.getSettings();
    try {
      UptimeService.saveSettings({ status_page_enabled: true });
      const now = new Date().toISOString();
      insertUptimeCheck(m.id, 'down', now);
      expect(UptimeService.update(m.id, { name: 'DNS' }).uptime_24h).toBe(0);
      expect(UptimeService.update(m.id, { target: 'example.org' })).toMatchObject({
        uptime_24h: null, uptime_7d: null, uptime_30d: null, recent_checks: [],
      });
      expect(UptimeService.getChecks(m.id)).toHaveLength(0);
      insertUptimeCheck(m.id, 'up', now);
      const current = UptimeService.getPublicStatus()!.monitors.find(row => row.id === m.id)!;
      expect(current.uptime_24h).toBe(100);
      expect(current.daily_history.reduce((n, d) => n + d.checks, 0)).toBe(1);
      expect(db.prepare('SELECT id FROM uptime_checks WHERE monitor_id=?').all(m.id)).toHaveLength(2);
    } finally {
      UptimeService.saveSettings(previous);
      UptimeService.remove(m.id);
    }
  });
});
