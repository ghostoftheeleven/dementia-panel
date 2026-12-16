import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db, initDatabase } from '../src/db/index.js';
import { createAdminApi, type TestEnv } from './helpers/api.js';
import { startTestServer } from './test-app.js';

describe('регрессии scope API-ключей', () => {
  let env: TestEnv;
  let admin: ReturnType<typeof createAdminApi>;

  beforeAll(async () => {
    initDatabase();
    env = await startTestServer();
    admin = createAdminApi(env, 'apikeyscopes');
  });

  afterAll(async () => {
    await env.close();
  });

  const createKey = async (scopes: string[]) => {
    const created = await admin.api('/api/api-keys', 'POST', { name: `k-${scopes.join(',')}`, scopes });
    expect(created.status).toBe(201);
    return created.body.key as string;
  };
  const asKey = (key: string, path: string, method = 'GET') => env.request(path, {
    method,
    headers: { Authorization: `Bearer ${key}`, 'content-type': 'application/json' },
  });

  it('subscribers:read читает список и карточку без token; subscribers:token разрешает видеть token', async () => {
    db.prepare('INSERT INTO subscribers (name, token) VALUES (?, ?)').run('Scoped user', 'sub_secret_token');
    const id = (db.prepare('SELECT id FROM subscribers WHERE name = ?').get('Scoped user') as { id: number }).id;
    const readKey = await createKey(['subscribers:read']);
    const tokenKey = await createKey(['subscribers:token']);

    const list = await asKey(readKey, '/api/subscribers');
    expect(list.status).toBe(200);
    const listBody = await list.json() as Array<Record<string, unknown>>;
    expect(listBody[0]).not.toHaveProperty('token');

    const one = await asKey(readKey, `/api/subscribers/${id}`);
    expect(one.status).toBe(200);
    const oneBody = await one.json() as Record<string, unknown>;
    expect(oneBody).not.toHaveProperty('token');

    const withToken = await asKey(tokenKey, `/api/subscribers/${id}`);
    expect(withToken.status).toBe(200);
    expect((await withToken.json() as Record<string, unknown>).token).toBe('sub_secret_token');
  });

  it('subscribers:write может вызвать реальный маршрут reset-token, а read-only ключ — нет', async () => {
    db.prepare('INSERT INTO subscribers (name, token) VALUES (?, ?)').run('Rotate user', 'sub_old_token');
    const id = (db.prepare('SELECT id FROM subscribers WHERE name = ?').get('Rotate user') as { id: number }).id;
    const writeKey = await createKey(['subscribers:write']);
    const readKey = await createKey(['subscribers:read']);

    expect((await asKey(readKey, `/api/subscribers/${id}/reset-token`, 'POST')).status).toBe(403);
    const res = await asKey(writeKey, `/api/subscribers/${id}/reset-token`, 'POST');
    expect(res.status).toBe(200);
    const body = await res.json() as { token?: string };
    expect(body.token).toMatch(/^sub_[0-9a-f]{32}$/);
    expect((db.prepare('SELECT token FROM subscribers WHERE id = ?').get(id) as { token: string }).token).toBe(body.token);
  });

  it('uptime:read открывает реальный маршрут /checks', async () => {
    const created = await admin.api('/api/uptime', 'POST', { name: 'scope-check', type: 'tcp', target: '192.0.2.10', port: 443, enabled: false });
    expect(created.status).toBe(201);
    const id = created.body.id as number;
    const key = await createKey(['uptime:read']);
    const res = await asKey(key, `/api/uptime/${id}/checks`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([]);
    expect((await asKey(key, `/api/uptime/${id}/history`)).status).toBe(403);
  });
});
