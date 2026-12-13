import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { initDatabase } from '../src/db/index.js';
import { createAdminApi, type TestEnv } from './helpers/api.js';
import { startTestServer } from './test-app.js';

describe('Скоупленные API-ключи (/api/api-keys)', () => {
  let env: TestEnv;
  let admin: ReturnType<typeof createAdminApi>;

  beforeAll(async () => {
    initDatabase();
    env = await startTestServer();
    admin = createAdminApi(env, 'apikeyadmin');
  });

  afterAll(async () => {
    await env.close();
  });

  it('создаёт ключ (показывается один раз), ограничивает доступ по scope и отзывает его', async () => {
    const created = await admin.api('/api/api-keys', 'POST', {
      name: 'Telegram Sales Bot',
      scopes: ['subscribers:read', 'subscribers:write'],
    });
    expect(created.status).toBe(201);
    expect(created.body.key).toMatch(/^dpk_[0-9a-f]{48}$/);
    const rawKey: string = created.body.key;
    const keyId: number = created.body.record.id;

    // Список не отдаёт сам ключ и его хэш
    const list = await admin.api('/api/api-keys');
    expect(list.status).toBe(200);
    expect(JSON.stringify(list.body)).not.toContain(rawKey);
    expect(list.body.keys[0]).toMatchObject({
      id: keyId,
      name: 'Telegram Sales Bot',
      key_prefix: rawKey.slice(0, 12),
      scopes: ['subscribers:read', 'subscribers:write'],
    });

    const botRequest = (path: string, method = 'GET', body?: unknown) =>
      env.request(path, {
        method,
        headers: { Authorization: `Bearer ${rawKey}`, 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
      });

    // Разрешённые эндпоинты работают
    const subs = await botRequest('/api/subscribers');
    expect(subs.status).toBe(200);

    const createdSub = await botRequest('/api/subscribers', 'POST', { name: 'BotUser' });
    expect(createdSub.status).toBe(201);

    // Чужие разделы (серверы, бэкапы, API-ключи) строго закрыты (403)
    expect((await botRequest('/api/servers')).status).toBe(403);
    expect((await botRequest('/api/backups/settings')).status).toBe(403);
    expect((await botRequest('/api/api-keys')).status).toBe(403);

    // Отзыв ключа немедленно блокирует его (401)
    expect((await admin.api(`/api/api-keys/${keyId}`, 'DELETE')).status).toBe(200);
    expect((await botRequest('/api/subscribers')).status).toBe(401);
  });

  it('отклоняет неизвестные scopes и пустой список разрешений', async () => {
    expect((await admin.api('/api/api-keys', 'POST', { name: 'Bad', scopes: [] })).status).toBe(400);
    expect((await admin.api('/api/api-keys', 'POST', { name: 'Bad', scopes: ['admin:all'] })).status).toBe(400);
  });
});
