import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { initDatabase } from '../src/db/index.js';
import { createAdminApi, type TestEnv } from './helpers/api.js';
import { startTestServer } from './test-app.js';

describe('Роль доступа «Оператор» (RBAC)', () => {
  let env: TestEnv;
  let admin: ReturnType<typeof createAdminApi>;

  beforeAll(async () => {
    initDatabase();
    env = await startTestServer();
    admin = createAdminApi(env, 'rbacadmin', 'AdminSecret123!');
  });

  afterAll(async () => {
    await env.close();
  });

  it('включает оператора, разрешает управление подписчиками и блокирует админские разделы', async () => {
    const save = await admin.api('/api/auth/operator', 'PUT', {
      enabled: true,
      username: 'ops_user',
      password: 'OperatorPassword123!',
      current_password: 'AdminSecret123!',
    });
    expect(save.status).toBe(200);
    expect(save.body).toEqual({ enabled: true, username: 'ops_user', has_password: true });

    const loginRes = await env.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'ops_user', password: 'OperatorPassword123!' }),
    });
    expect(loginRes.status).toBe(200);
    const loginBody = await loginRes.json();
    expect(loginBody.user).toEqual({ id: 0, username: 'ops_user', role: 'operator' });
    const opToken: string = loginBody.token;

    const opApi = (path: string, method = 'GET', body?: unknown) =>
      env.request(path, {
        method,
        headers: { Authorization: `Bearer ${opToken}`, 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
      });

    // Разрешено: чтение серверов, создание/управление подписчиками, выход
    expect((await opApi('/api/auth/me')).status).toBe(200);
    expect((await opApi('/api/servers')).status).toBe(200);
    const subRes = await opApi('/api/subscribers', 'POST', { name: 'OpsSubscriber' });
    expect(subRes.status).toBe(201);

    // Запрещено: создание/удаление серверов, бэкапы, API-ключи, установка плагинов, настройки оператора
    expect((await opApi('/api/servers', 'POST', { name: 'Bad', host: '1.2.3.4' })).status).toBe(403);
    expect((await opApi('/api/backups/settings')).status).toBe(403);
    expect((await opApi('/api/api-keys')).status).toBe(403);
    expect((await opApi('/api/plugins/privatebin/install', 'POST')).status).toBe(403);
    expect((await opApi('/api/auth/operator')).status).toBe(403);

    // Отключение оператора мгновенно завершает его сессию (401)
    const disable = await admin.api('/api/auth/operator', 'PUT', {
      enabled: false,
      username: 'ops_user',
      current_password: 'AdminSecret123!',
    });
    expect(disable.status).toBe(200);
    expect((await opApi('/api/auth/me')).status).toBe(401);
  });
});
