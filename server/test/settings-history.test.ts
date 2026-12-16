import { afterAll, beforeAll, expect, it } from 'vitest';
import { db, initDatabase, setSetting } from '../src/db/index.js';
import { createAdminApi } from './helpers/api.js';
import { startTestServer, type TestEnv } from './test-app.js';

let env: TestEnv;
beforeAll(async () => {
  initDatabase(44);
  setSetting('sub_announce', 'Прежний текст');
  initDatabase();
  env = await startTestServer();
});
afterAll(() => env.close());

it('переход v44 → v45, зашифрованный снимок, комментарий и откат штатным PUT', async () => {
  const { api } = createAdminApi(env, 'appearanceadmin');
  const base = '/api/settings/history/appearance';
  const save = (announce: string) => api('/api/subscription-settings', 'PUT', { settings: { announce } });
  expect((await save('Новый текст')).status).toBe(200);
  await save('Новый текст');
  expect((await save('x'.repeat(201))).status).toBe(400);
  const list = (await api(base)).body;
  expect(list).toMatchObject([{ actor: 'appearanceadmin', fields: ['announce'] }]);
  expect(JSON.stringify(list)).not.toContain('Прежний текст');
  expect(db.prepare('SELECT snapshot FROM settings_history').get()?.snapshot).toMatch(/^enc:v1:/);
  const url = base + '/' + list[0].id;
  expect((await api(url + '/comment', 'PUT', { comment: 'Уточнение' })).status).toBe(200);
  expect((await api(base)).body[0].comment).toBe('Уточнение');
  const old = (await api(url)).body;
  expect(old.announce).toBe('Прежний текст');
  expect((await save(old.announce)).body.settings.announce).toBe('Прежний текст');
  expect((await api(base)).body).toHaveLength(2);
});

it('разделы изолированы, доступ к старым версиям ограничен по времени', async () => {
  const { api } = createAdminApi(env, 'panelhistory');
  const base = '/api/settings/history/';
  await api('/api/settings', 'PUT', { client_mtu: 1300, secret: 'private' });
  await api('/api/providers/budgets', 'PUT', { RUB: 100 });
  const panel = (await api(base + 'panel')).body;
  expect(panel).toMatchObject([{ fields: ['client_mtu'] }]);
  expect((await api(base + 'panel/' + panel[0].id)).body).toEqual({ public_url: '', client_mtu: 1280, client_dns: '1.1.1.1, 8.8.8.8' });
  expect((await api(base + 'budgets/' + panel[0].id)).status).toBe(404);
  expect((await api(base + 'budgets')).body).toMatchObject([{ fields: ['RUB'] }]);
  db.prepare("UPDATE settings_history SET created_at=datetime('now','-31 days')").run();
  expect((await api(base + 'panel/' + panel[0].id)).status).toBe(404);
  expect((await api(base + 'budgets')).body).toEqual([]);
});
