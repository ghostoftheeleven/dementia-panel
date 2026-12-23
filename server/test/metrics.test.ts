import { afterAll, beforeAll, expect, it } from 'vitest';
import { initDatabase } from '../src/db/index.js';
import { ApiKeyService } from '../src/services/api-key.service.js';
import { AuthService } from '../src/services/auth.service.js';
import { createAdminApi } from './helpers/api.js';
import { insertServer } from './helpers/db.js';
import { startTestServer, type TestEnv } from './test-app.js';

let env: TestEnv;
let admin: ReturnType<typeof createAdminApi>;
let guestToken: string;

beforeAll(async () => {
  initDatabase();
  insertServer();
  env = await startTestServer();
  admin = createAdminApi(env, 'metrics_admin', 'AdminPassword123!');
  AuthService.saveGuestSettings({ enabled: true, username: 'metrics_guest', password: 'GuestPassword123!' });
  const guest = AuthService.loginWithTotp('metrics_guest', 'GuestPassword123!');
  if (!guest || typeof guest === 'string') throw new Error('Не удалось войти как гость');
  guestToken = guest.token;
});
afterAll(() => env.close());

it('отдаёт агрегаты в формате Prometheus без адресов и секретов', async () => {
  const res = await admin.api('/api/metrics');
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type')).toContain('text/plain');
  expect(res.headers.get('cache-control')).toBe('no-store');
  expect(res.body).toContain('# TYPE velafall_up gauge');
  expect(res.body).toContain('velafall_up 1');
  expect(res.body).toMatch(/velafall_panel_info\{version="[^"]+"\} 1/);
  expect(res.body).toMatch(/velafall_servers\{status="online"\} 1/);
  expect(res.body).toContain('velafall_db_bytes{file="main"} ');
  expect(res.body).toContain('velafall_db_bytes{file="wal"} ');
  expect(res.body).toContain('velafall_plugins_installed ');
  expect(res.body).not.toContain('192.0.2.');
});

it('закрывает метрики гостю', async () => {
  const res = await env.request('/api/metrics', { headers: { Authorization: `Bearer ${guestToken}` } });
  expect(res.status).toBe(403);
});

it('выдаёт метрики API-ключу со скоупом metrics:read и отклоняет ключ без него', async () => {
  const allowed = ApiKeyService.create({ name: 'prometheus', scopes: ['metrics:read'] });
  const ok = await env.request('/api/metrics', { headers: { Authorization: `Bearer ${allowed.key}` } });
  expect(ok.status).toBe(200);
  expect(await ok.text()).toContain('velafall_up 1');

  const denied = ApiKeyService.create({ name: 'subscribers-only', scopes: ['subscribers:read'] });
  const res = await env.request('/api/metrics', { headers: { Authorization: `Bearer ${denied.key}` } });
  expect(res.status).toBe(403);
});
