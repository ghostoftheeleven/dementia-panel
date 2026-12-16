import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db, initDatabase } from '../src/db/index.js';
import { createAdminApi, type TestEnv } from './helpers/api.js';
import { startTestServer } from './test-app.js';

const ADMIN_PASSWORD = 'TestPassword123!';
const GUEST_PASSWORD = 'GuestPassword456';

describe('Управление подписчиками: тарифы, архив, история, массовое продление и CSV', () => {
  let env: TestEnv;
  let admin: ReturnType<typeof createAdminApi>;

  beforeAll(async () => {
    initDatabase();
    env = await startTestServer();
    admin = createAdminApi(env, 'subscriber_mgmt_admin', ADMIN_PASSWORD);
  });

  afterAll(async () => {
    await env.close();
  });

  it('миграция v43 создаёт пять предзаполненных тарифов и таблицу истории', async () => {
    const res = await admin.api('/api/subscribers/tariffs');
    expect(res.status).toBe(200);
    expect(res.body.map((tariff: any) => tariff.name)).toEqual(['Тестовый', 'Стандарт', 'Расширенный', 'Семейный', 'Безлимитный']);
    expect(res.body[0]).toMatchObject({ days: 3, traffic_limit: 10737418240, sort_order: 1 });
    expect(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='subscriber_limit_history'").get()).toBeTruthy();
    expect(db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='idx_subscriber_limit_history_sub'").get()).toBeTruthy();
  });

  it('поддерживает CRUD тарифных шаблонов и очищает tariff_id при удалении', async () => {
    const created = await admin.api('/api/subscribers/tariffs', 'POST', {
      name: 'VIP', days: 60, traffic_limit: 123456789, description: 'для теста', sort_order: 10,
    });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ name: 'VIP', days: 60, traffic_limit: 123456789, description: 'для теста', sort_order: 10 });
    const tariffId = created.body.id;

    const updated = await admin.api(`/api/subscribers/tariffs/${tariffId}`, 'PUT', { days: 61, traffic_limit: 223456789, sort_order: 11 });
    expect(updated.status).toBe(200);
    expect(updated.body).toMatchObject({ id: tariffId, days: 61, traffic_limit: 223456789, sort_order: 11 });

    const sub = await admin.api('/api/subscribers', 'POST', { name: 'Тарифный пользователь', tariff_id: tariffId });
    expect(sub.status).toBe(201);
    expect(sub.body.tariff_id).toBe(tariffId);

    expect((await admin.api(`/api/subscribers/tariffs/${tariffId}`, 'DELETE')).body).toEqual({ ok: true });
    expect((db.prepare('SELECT tariff_id FROM subscribers WHERE id = ?').get(sub.body.id) as any).tariff_id).toBeNull();

    expect((await admin.api('/api/subscribers/tariffs', 'POST', { name: 'x', days: 0 })).status).toBe(400);
    expect((await admin.api(`/api/subscribers/tariffs/${tariffId}`, 'PUT', { name: 'x' })).status).toBe(404);
  });

  it('корзина сохраняет конфликтующий тариф до явного переименования и исключает повтор', async () => {
    const base = '/api/subscribers/tariffs';
    const item = (await admin.api(base, 'POST', { name: 'Пробный', days: 7, traffic_limit: 99 })).body;
    const sub = (await admin.api('/api/subscribers', 'POST', { name: 'Для корзины', tariff_id: item.id })).body;
    await admin.api(`${base}/${item.id}`, 'DELETE');
    expect((await admin.api(base + '/trash')).body).toContainEqual(expect.objectContaining({ id: item.id, days: 7 }));
    await admin.api(base, 'POST', { name: item.name, days: 30 });
    const restore = `${base}/trash/${item.id}/restore`;
    expect((await admin.api(restore, 'POST')).status).toBe(409);
    const restored = await admin.api(restore, 'POST', { name: 'Прежний тариф' });
    expect(restored.status).toBe(201);
    expect(restored.body).toMatchObject({ name: 'Прежний тариф', days: 7, traffic_limit: 99 });
    expect(restored.body.id).not.toBe(item.id);
    expect((await admin.api(restore, 'POST')).status).toBe(404);
    expect(db.prepare('SELECT tariff_id FROM subscribers WHERE id=?').get(sub.id)?.tariff_id).toBeNull();
    await admin.api(`${base}/${restored.body.id}`, 'DELETE');
    db.prepare("UPDATE tariff_trash SET deleted_at=datetime('now','-31 days')").run();
    expect((await admin.api(base + '/trash')).body).toEqual([]);
    expect((await admin.api(`${base}/trash/${restored.body.id}/restore`, 'POST')).status).toBe(404);
  });

  it('сохраняет группу, метки и заметки, архивирует пользователя и пишет историю', async () => {
    const tariff = (db.prepare("SELECT id FROM subscriber_tariffs WHERE name = 'Стандарт'").get() as any).id;
    const created = await admin.api('/api/subscribers', 'POST', {
      name: 'Расширенный пользователь',
      group_name: ' Клиенты ',
      tags: ['vip', 'vip', ' оплата ', ''],
      notes: 'позвонить перед продлением',
      tariff_id: tariff,
      archived: true,
      traffic_limit: 1000,
      expire_at: '2030-01-01T00:00:00.000Z',
    });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      group_name: 'Клиенты', tags: ['vip', 'оплата'], notes: 'позвонить перед продлением', tariff_id: tariff,
      archived: true, enabled: 0,
    });
    const id = created.body.id as number;

    const historyAfterCreate = await admin.api(`/api/subscribers/${id}/history`);
    expect(historyAfterCreate.status).toBe(200);
    expect(historyAfterCreate.body[0]).toMatchObject({ subscriber_id: id, action: 'create', actor: 'subscriber_mgmt_admin', new_traffic_limit: 1000 });

    const updated = await admin.api(`/api/subscribers/${id}`, 'PUT', {
      group_name: null,
      tags: ['новая'],
      notes: 'обновлено',
      traffic_limit: 2000,
      expire_at: '2031-01-01T00:00:00.000Z',
    });
    expect(updated.status).toBe(200);
    expect(updated.body).toMatchObject({ group_name: null, tags: ['новая'], notes: 'обновлено', traffic_limit: 2000 });

    expect((await admin.api(`/api/subscribers/${id}/unarchive`, 'POST')).body).toMatchObject({ archived: false, enabled: 1 });
    expect((await admin.api(`/api/subscribers/${id}/archive`, 'POST')).body).toMatchObject({ archived: true, enabled: 0 });

    const history = await admin.api(`/api/subscribers/${id}/history`);
    expect(history.body.map((row: any) => row.action).slice(0, 3)).toEqual(['archive', 'unarchive', 'update']);
    expect(history.body.length).toBeLessThanOrEqual(50);

    const reset = await admin.api(`/api/subscribers/${id}/reset-traffic`, 'POST');
    expect(reset.status).toBe(200);
    expect((await admin.api(`/api/subscribers/${id}/history`)).body[0]).toMatchObject({ action: 'reset_traffic' });

    expect((await admin.api(`/api/subscribers/${id}`, 'PUT', { tags: Array.from({ length: 11 }, (_, i) => `tag${i}`) })).status).toBe(400);
    expect((await admin.api(`/api/subscribers/${id}`, 'PUT', { tariff_id: 999999 })).status).toBe(400);
  });

  it('массово продлевает на дни, возвращает из архива и применяет тариф', async () => {
    const first = await admin.api('/api/subscribers', 'POST', {
      name: 'Массовый 1', expire_at: '2000-01-01T00:00:00.000Z', archived: true,
    });
    const second = await admin.api('/api/subscribers', 'POST', {
      name: 'Массовый 2', expire_at: '2000-01-01T00:00:00.000Z',
    });
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);

    const before = Date.now();
    const extended = await admin.api('/api/subscribers/bulk-extend', 'POST', {
      subscriber_ids: [first.body.id, second.body.id, 999999], days: 10, reset_traffic: true, unarchive: true,
    });
    expect(extended.status).toBe(200);
    expect(extended.body.updated).toBe(2);
    expect(extended.body.subscribers).toHaveLength(2);
    const firstResult = extended.body.subscribers.find((sub: any) => sub.id === first.body.id);
    expect(firstResult).toMatchObject({ archived: false, enabled: 1, suspended: false });
    expect(new Date(firstResult.expire_at).getTime()).toBeGreaterThanOrEqual(before + 9 * 86_400_000);
    expect(new Date(firstResult.expire_at).getTime()).toBeLessThanOrEqual(Date.now() + 11 * 86_400_000);

    const history = await admin.api(`/api/subscribers/${first.body.id}/history`);
    expect(history.body[0]).toMatchObject({ action: 'extend', note: expect.stringContaining('сброшен трафик') });

    const tariff = (db.prepare("SELECT * FROM subscriber_tariffs WHERE name = 'Расширенный'").get() as any);
    const applied = await admin.api('/api/subscribers/bulk-extend', 'POST', {
      subscriber_ids: [first.body.id], tariff_id: tariff.id,
    });
    expect(applied.status).toBe(200);
    expect(applied.body.updated).toBe(1);
    expect(applied.body.subscribers[0]).toMatchObject({ traffic_limit: tariff.traffic_limit, tariff_id: tariff.id, suspended: false });
    expect((await admin.api(`/api/subscribers/${first.body.id}/history`)).body[0]).toMatchObject({ action: 'tariff', new_traffic_limit: tariff.traffic_limit });

    expect((await admin.api('/api/subscribers/bulk-extend', 'POST', { subscriber_ids: [], days: 1 })).status).toBe(400);
    expect((await admin.api('/api/subscribers/bulk-extend', 'POST', { subscriber_ids: [first.body.id] })).status).toBe(400);
    expect((await admin.api('/api/subscribers/bulk-extend', 'POST', { subscriber_ids: [first.body.id], days: 1, tariff_id: tariff.id })).status).toBe(400);
    expect((await admin.api('/api/subscribers/bulk-extend', 'POST', { subscriber_ids: [first.body.id], days: 3651 })).status).toBe(400);
  });

  it('экспортирует CSV с BOM и защитой от формул, но без токенов и секретов; гостю отказывает', async () => {
    const created = await admin.api('/api/subscribers', 'POST', {
      name: '=HYPERLINK("https://evil.example","click")',
      group_name: '@группа',
      tags: ['=метка'],
      notes: '+заметка',
      traffic_limit: 12345,
    });
    expect(created.status).toBe(201);
    const secretToken = created.body.token as string;

    const res = await env.request('/api/subscribers/export.csv', { headers: { Authorization: `Bearer ${admin.token}` } });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/csv; charset=utf-8');
    expect(res.headers.get('content-disposition')).toContain('attachment');
    expect(res.headers.get('content-disposition')).toContain('subscribers.csv');
    const csv = Buffer.from(await res.arrayBuffer()).toString('utf8');
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(csv).toContain('ID,Имя,Статус,Архив,Группа,Метки,Страна,Лимит трафика (байт),Использовано (байт),Действует до,Серверов,Создан,Заметки');
    expect(csv).not.toContain(secretToken);
    expect(csv).not.toContain('client_private_key');
    expect(csv).not.toContain('client_uuid');
    expect(csv).toContain('\'=HYPERLINK');
    expect(csv).toContain('\'@группа');
    expect(csv).toContain('\'=метка');
    expect(csv).toContain('\'+заметка');

    const guestSetup = await admin.api('/api/auth/guest', 'PUT', {
      enabled: true, username: 'guest', password: GUEST_PASSWORD, current_password: ADMIN_PASSWORD,
    });
    expect(guestSetup.status).toBe(200);
    const login = await env.request('/api/auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'guest', password: GUEST_PASSWORD }),
    });
    expect(login.status).toBe(200);
    const guestToken = ((await login.json()) as any).token as string;
    const guestExport = await env.request('/api/subscribers/export.csv', { headers: { Authorization: `Bearer ${guestToken}` } });
    expect(guestExport.status).toBe(403);
  });
});
