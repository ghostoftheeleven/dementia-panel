import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { initDatabase } from '../src/db/index.js';
import { startTestServer } from './test-app.js';
import { createAdminApi } from './helpers/api.js';
import { UptimeService, type UptimeCheckOutcome, type UptimeMonitorRow } from '../src/services/uptime.service.js';

describe('Встроенный Uptime-мониторинг', () => {
  let env: Awaited<ReturnType<typeof startTestServer>>;
  let api: ReturnType<typeof createAdminApi>['api'];
  let originalExecutor: (m: UptimeMonitorRow) => Promise<UptimeCheckOutcome>;

  beforeAll(async () => {
    initDatabase();
    env = await startTestServer();
    ({ api } = createAdminApi(env, 'uptime_admin'));
    originalExecutor = UptimeService.executor;
  });

  afterAll(async () => {
    UptimeService.executor = originalExecutor;
    await env.close();
  });

  beforeEach(() => {
    UptimeService.executor = originalExecutor;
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
});
