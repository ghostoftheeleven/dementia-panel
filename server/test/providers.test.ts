import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { db, initDatabase, setSetting } from '../src/db/index.js';
import { isEncrypted } from '../src/services/secrets.service.js';
import { AuthService } from '../src/services/auth.service.js';
import { ProviderService } from '../src/services/provider.service.js';
import { daysBetween, isoDate, nextDueDate, reminderText } from '../src/utils/providers.js';
import { createAdminApi } from './helpers/api.js';
import { startTestServer, TestEnv } from './test-app.js';

let env: TestEnv;
let admin: ReturnType<typeof createAdminApi>;
let nodeId: number;

const utc = (s: string) => new Date(`${s}Z`);

beforeAll(async () => {
  initDatabase();
  env = await startTestServer();
  admin = createAdminApi(env, 'providersadmin');
  const server = await admin.api('/api/servers', 'POST', { name: 'Нода Хельсинки', host: '192.0.2.50', ssh_password: 'secret' });
  expect(server.status).toBe(201);
  nodeId = server.body.id ?? server.body.server?.id;
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  db.exec('DELETE FROM provider_accounts; DELETE FROM provider_reminders; DELETE FROM provider_price_history');
  for (const key of ['telegram_bot_token', 'telegram_chat_id', 'telegram_enabled', 'providers_remind_days', 'providers_remind_hour', 'providers_remind_enabled', 'providers_budgets', 'migration_state', 'migration_expires_at']) {
    setSetting(key, null);
  }
  AuthService.saveGuestSettings({ enabled: false, username: '' });
});

/** Подменяет только запросы к Telegram: тестовое приложение запрашивается тем же fetch */
function stubTelegram(handler: (url: string, init: any) => Response | Promise<Response>) {
  const realFetch = globalThis.fetch;
  const mock = vi.fn(handler as any);
  vi.stubGlobal('fetch', (input: any, init: any) => (String(input).startsWith('https://api.telegram.org/') ? mock(String(input), init) : realFetch(input, init)));
  return mock;
}

function enableTelegram() {
  setSetting('telegram_enabled', '1');
  setSetting('telegram_chat_id', '123456');
  // токен хранится зашифрованным, поэтому сохраняем его тем же сервисом
  return import('../src/services/telegram.service.js').then(({ TelegramService }) => {
    TelegramService.saveSettings({ enabled: true, chat_id: '123456', bot_token: '123456:ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefgh', notify_info: false });
  });
}

describe('дата ближайшего платежа', () => {
  it('ежемесячный платёж: сегодня, позже в месяце и уже прошедший', () => {
    expect(isoDate(nextDueDate(utc('2026-11-10T10:00:00'), 10, null))).toBe('2026-11-10');
    expect(isoDate(nextDueDate(utc('2026-11-10T10:00:00'), 15, null))).toBe('2026-11-15');
    expect(isoDate(nextDueDate(utc('2026-11-10T10:00:00'), 5, null))).toBe('2026-12-05');
    expect(isoDate(nextDueDate(utc('2026-12-20T10:00:00'), 5, null))).toBe('2027-01-05');
  });

  it('31-е число в коротком месяце переносится на последний день месяца', () => {
    expect(isoDate(nextDueDate(utc('2027-02-01T00:00:00'), 31, null))).toBe('2027-02-28');
    expect(isoDate(nextDueDate(utc('2028-02-01T00:00:00'), 31, null))).toBe('2028-02-29');
  });

  it('с месяцем платёж ежегодный (день/месяц)', () => {
    expect(isoDate(nextDueDate(utc('2026-11-10T00:00:00'), 15, 3))).toBe('2027-03-15');
    expect(isoDate(nextDueDate(utc('2026-01-10T00:00:00'), 15, 3))).toBe('2026-03-15');
    expect(daysBetween(utc('2026-11-14T22:00:00'), utc('2026-11-15T00:00:00'))).toBe(1);
  });

  it('текст напоминания не содержит логина и пароля', () => {
    const text = reminderText({ name: 'Хельсинки', host: '192.0.2.50', daysLeft: 1, due: utc('2026-11-15T00:00:00'), amount: 500, currency: 'RUB', url: 'https://cabinet.example/' });
    expect(text).toContain('Завтра (15.11)');
    expect(text).toContain('500 ₽');
    expect(text).toContain('https://cabinet.example/');
  });
});

describe('API провайдеров', () => {
  it('список содержит панель и ноду; пароль хранится зашифрованным и не отдаётся в списке', async () => {
    const before = await admin.api('/api/providers');
    expect(before.status).toBe(200);
    expect(before.body.items.map((i: any) => `${i.target_type}:${i.target_id}`)).toEqual(['panel:0', `node:${nodeId}`]);

    const saved = await admin.api(`/api/providers/node/${nodeId}`, 'PUT', {
      url: 'https://cabinet.example/login', login: 'user@example.com', password: 'S3cret-пароль', amount: '499,5', currency: 'EUR', pay_day: 15, pay_month: 3,
    });
    expect(saved.status).toBe(200);
    const item = saved.body.items.find((i: any) => i.target_type === 'node');
    expect(item).toMatchObject({ login: 'user@example.com', password_saved: true, amount: 499.5, currency: 'EUR', pay_day: 15, pay_month: 3 });
    expect(JSON.stringify(saved.body)).not.toContain('S3cret');

    const raw = db.prepare("SELECT password FROM provider_accounts WHERE target_type = 'node'").get() as { password: string };
    expect(isEncrypted(raw.password)).toBe(true);
    expect(raw.password).not.toContain('S3cret');

    const revealed = await admin.api(`/api/providers/node/${nodeId}/password`);
    expect(revealed.body.password).toBe('S3cret-пароль');
  });

  it('пароль сохраняется в точности как введён, с пробелами по краям (#88)', async () => {
    await admin.api(`/api/providers/panel/0`, 'PUT', { login: 'a', password: ' test-password ' });
    expect((await admin.api('/api/providers/panel/0/password')).body.password).toBe(' test-password ');
    await admin.api(`/api/providers/panel/0`, 'PUT', { login: 'a', password: '   ' });
    expect((await admin.api('/api/providers/panel/0/password')).body.password).toBe('   ');
    // null и пустая строка по-прежнему стирают пароль
    await admin.api(`/api/providers/panel/0`, 'PUT', { login: 'a', password: null });
    expect((await admin.api('/api/providers/panel/0/password')).status).toBe(404);
  });

  it('пароль без поля password не меняется, пустая строка его стирает', async () => {
    await admin.api(`/api/providers/panel/0`, 'PUT', { login: 'a', password: 'p1' });
    await admin.api(`/api/providers/panel/0`, 'PUT', { login: 'b' });
    expect((await admin.api('/api/providers/panel/0/password')).body.password).toBe('p1');
    await admin.api(`/api/providers/panel/0`, 'PUT', { login: 'b', password: '' });
    expect((await admin.api('/api/providers/panel/0/password')).status).toBe(404);
  });

  it('проверяет данные: ссылка только http(s), день 1–31, месяц без дня запрещён, чужой сервер — 404', async () => {
    expect((await admin.api('/api/providers/panel/0', 'PUT', { url: 'javascript:alert(1)' })).status).toBe(400);
    expect((await admin.api('/api/providers/panel/0', 'PUT', { pay_day: 32 })).status).toBe(400);
    expect((await admin.api('/api/providers/panel/0', 'PUT', { pay_month: 3 })).status).toBe(400);
    expect((await admin.api('/api/providers/panel/0', 'PUT', { amount: -1 })).status).toBe(400);
    expect((await admin.api('/api/providers/node/99999', 'PUT', { login: 'x' })).status).toBe(404);
    expect((await admin.api('/api/providers/other/1', 'PUT', { login: 'x' })).status).toBe(404);
  });

  it('пустая форма удаляет запись, гость и неавторизованный доступа не имеют', async () => {
    await admin.api('/api/providers/panel/0', 'PUT', { login: 'a' });
    await admin.api('/api/providers/panel/0', 'PUT', {});
    expect((db.prepare('SELECT COUNT(*) AS c FROM provider_accounts').get() as { c: number }).c).toBe(0);
    expect((await env.request('/api/providers')).status).toBe(401);
  });

  it('настройки напоминаний проверяются и сохраняются', async () => {
    expect((await admin.api('/api/providers/settings', 'PUT', { remind_enabled: true, remind_days: [], remind_hour: 6 })).status).toBe(400);
    expect((await admin.api('/api/providers/settings', 'PUT', { remind_enabled: true, remind_days: [99], remind_hour: 6 })).status).toBe(400);
    expect((await admin.api('/api/providers/settings', 'PUT', { remind_enabled: true, remind_days: [1, 0], remind_hour: 25 })).status).toBe(400);
    const ok = await admin.api('/api/providers/settings', 'PUT', { remind_enabled: true, remind_days: [0, 3, 1], remind_hour: 8 });
    expect(ok.body.settings).toEqual({ remind_enabled: true, remind_days: [3, 1, 0], remind_hour: 8 });
  });
});

describe('финансовая аналитика провайдеров', () => {
  it('пишет историю цены при создании, смене суммы/валюты и удалении, но не при смене только логина или URL', async () => {
    await admin.api('/api/providers/panel/0', 'PUT', {
      url: 'https://cabinet.example/', login: 'first-login', password: 'first-password', amount: 100, currency: 'RUB',
    });
    await admin.api('/api/providers/panel/0', 'PUT', {
      url: 'https://cabinet.example/other', login: 'second-login', password: 'second-password', amount: 100, currency: 'RUB',
    });
    let rows = db.prepare('SELECT amount, currency FROM provider_price_history WHERE target_type = ? AND target_id = ? ORDER BY id').all('panel', 0) as any[];
    expect(rows).toEqual([{ amount: 100, currency: 'RUB' }]);

    await admin.api('/api/providers/panel/0', 'PUT', { login: 'second-login', amount: 120, currency: 'RUB' });
    await admin.api('/api/providers/panel/0', 'PUT', { login: 'second-login', amount: 120, currency: 'USD' });
    await admin.api('/api/providers/panel/0', 'DELETE');
    rows = db.prepare('SELECT amount, currency FROM provider_price_history WHERE target_type = ? AND target_id = ? ORDER BY id').all('panel', 0) as any[];
    expect(rows).toEqual([
      { amount: 100, currency: 'RUB' },
      { amount: 120, currency: 'RUB' },
      { amount: 120, currency: 'USD' },
      { amount: null, currency: 'USD' },
    ]);
    expect(JSON.stringify(rows)).not.toContain('second-login');
    expect(JSON.stringify(rows)).not.toContain('second-password');
  });

  it('сохраняет и проверяет бюджеты, проценты считает строго раздельно по валютам', async () => {
    await admin.api(`/api/providers/node/${nodeId}`, 'PUT', { amount: 1200, currency: 'RUB' });
    await admin.api('/api/providers/panel/0', 'PUT', { amount: 100, currency: 'USD' });

    for (const budgets of [
      { RUB: 0, USD: null, EUR: null },
      { RUB: -1, USD: null, EUR: null },
      { RUB: 100_000_001, USD: null, EUR: null },
      { RUB: 'не число', USD: null, EUR: null },
    ]) {
      expect((await admin.api('/api/providers/budgets', 'PUT', budgets)).status).toBe(400);
    }

    const saved = await admin.api('/api/providers/budgets', 'PUT', { RUB: '1000,50', USD: '', EUR: 500 });
    expect(saved.status).toBe(200);
    expect(saved.body.budgets).toEqual({ RUB: 1000.5, USD: null, EUR: 500 });
    const summary = saved.body.analytics.currency_summary;
    expect(summary.find((row: any) => row.currency === 'RUB')).toEqual({
      currency: 'RUB', monthly_total: 1200, annual_forecast: 14400, budget: 1000.5, budget_percent: 119.9, over_budget: true, item_count: 1,
    });
    expect(summary.find((row: any) => row.currency === 'USD')).toMatchObject({
      monthly_total: 100, annual_forecast: 1200, budget: null, budget_percent: null, over_budget: false, item_count: 1,
    });
    expect(summary.find((row: any) => row.currency === 'EUR')).toMatchObject({
      monthly_total: 0, annual_forecast: 0, budget: 500, budget_percent: 0, over_budget: false, item_count: 0,
    });

    const analytics = await admin.api('/api/providers/analytics');
    expect(analytics.status).toBe(200);
    expect(analytics.body.budgets).toEqual({ RUB: 1000.5, USD: null, EUR: 500 });
  });

  it('строит календарь на 90 дней: месячная оплата повторяется, годовая списывает 12 месячных сумм', async () => {
    await admin.api(`/api/providers/node/${nodeId}`, 'PUT', { amount: 100, currency: 'RUB', pay_day: 15 });
    await admin.api('/api/providers/panel/0', 'PUT', { amount: 50, currency: 'USD', pay_day: 20, pay_month: 3 });

    const analytics = ProviderService.analytics(utc('2027-01-10T12:00:00'));
    const monthly = analytics.calendar.filter((event) => event.target_type === 'node');
    expect(monthly.map((event) => [event.date, event.days_left])).toEqual([
      ['2027-01-15', 5],
      ['2027-02-15', 36],
      ['2027-03-15', 64],
    ]);
    expect(monthly[0]).toMatchObject({ amount: 100, charge_amount: 100, currency: 'RUB', is_annual: false });

    const annual = analytics.calendar.filter((event) => event.target_type === 'panel');
    expect(annual).toHaveLength(1);
    expect(annual[0]).toMatchObject({
      date: '2027-03-20', days_left: 69, amount: 50, charge_amount: 600, currency: 'USD', is_annual: true,
    });
    expect(analytics.calendar.map((event) => event.date)).toEqual([...analytics.calendar.map((event) => event.date)].sort());
  });

  it('строит месячный тренд за 12 месяцев по последнему состоянию цены, не складывая валюты', () => {
    const insert = db.prepare('INSERT INTO provider_price_history (target_type, target_id, amount, currency, recorded_at) VALUES (?, ?, ?, ?, ?)');
    insert.run('node', nodeId, 100, 'RUB', '2026-01-05 10:00:00');
    insert.run('panel', 0, 2, 'USD', '2026-02-01 10:00:00');
    insert.run('node', nodeId, 150, 'RUB', '2026-03-10 10:00:00');
    insert.run('panel', 0, null, 'USD', '2026-04-01 10:00:00');

    const analytics = ProviderService.analytics(utc('2026-12-15T12:00:00'));
    expect(analytics.monthly_trend).toHaveLength(12);
    expect(analytics.monthly_trend[0].month).toBe('2026-01');
    expect(analytics.monthly_trend.at(-1)?.month).toBe('2026-12');
    const byMonth = new Map(analytics.monthly_trend.map((point) => [point.month, point.totals]));
    expect(byMonth.get('2026-01')).toEqual({ RUB: 100 });
    expect(byMonth.get('2026-02')).toEqual({ RUB: 100, USD: 2 });
    expect(byMonth.get('2026-03')).toEqual({ RUB: 150, USD: 2 });
    expect(byMonth.get('2026-04')).toEqual({ RUB: 150 });

    db.prepare("INSERT INTO provider_accounts (target_type, target_id, amount, currency, updated_at) VALUES ('node', ?, 200, 'EUR', datetime('now'))").run(nodeId);
    const withCurrent = ProviderService.analytics(utc('2026-12-15T12:00:00'));
    expect(withCurrent.monthly_trend.at(-1)?.totals.EUR).toBe(200);
  });

  it('история цен в аналитике содержит имена без логинов и паролей, удалённый объект подписан', async () => {
    await admin.api(`/api/providers/node/${nodeId}`, 'PUT', { login: 'history-login', password: 'history-password', amount: 300, currency: 'EUR' });
    const created = await admin.api('/api/servers', 'POST', { name: 'Временная нода', host: '192.0.2.60', ssh_password: 'secret' });
    expect(created.status).toBe(201);
    const temporaryId = created.body.id ?? created.body.server?.id;
    await admin.api(`/api/providers/node/${temporaryId}`, 'PUT', { amount: 100, currency: 'RUB' });
    await admin.api(`/api/providers/node/${temporaryId}`, 'DELETE');
    db.prepare('DELETE FROM servers WHERE id = ?').run(temporaryId);

    const analytics = await admin.api('/api/providers/analytics');
    expect(analytics.status).toBe(200);
    const body = JSON.stringify(analytics.body.price_history);
    expect(body).not.toContain('history-login');
    expect(body).not.toContain('history-password');
    expect(analytics.body.price_history.some((row: any) => row.target_name === 'Нода Хельсинки')).toBe(true);
    expect(analytics.body.price_history.some((row: any) => row.target_name === 'Удалённый объект' && row.amount === null)).toBe(true);
  });

  it('отдаёт CSV без секретов и query-параметров, экранирует формулы; гость получает 403', async () => {
    await admin.api(`/api/providers/node/${nodeId}`, 'PUT', {
      url: 'https://user:secret@cabinet.example:8443/billing?token=query-secret',
      login: 'csv-login', password: 'csv-password', amount: 499.5, currency: 'EUR', pay_day: 15,
    });
    const month = new Date().toISOString().slice(0, 7);
    db.prepare('INSERT INTO node_month_usage (server_id, client_id, month, bytes) VALUES (?, ?, ?, ?)').run(nodeId, 999001, month, 12345);
    const originalName = db.prepare('SELECT name FROM servers WHERE id = ?').get(nodeId) as { name: string };
    db.prepare('UPDATE servers SET name = ? WHERE id = ?').run('=1+1', nodeId);
    let text = '';
    let res: Response;
    try {
      res = await env.request('/api/providers/export.csv', { headers: { Authorization: `Bearer ${admin.token}` } });
      text = Buffer.from(await res.arrayBuffer()).toString('utf8');
    } finally {
      db.prepare('UPDATE servers SET name = ? WHERE id = ?').run(originalName.name, nodeId);
      db.prepare('DELETE FROM node_month_usage WHERE server_id = ? AND client_id = ?').run(nodeId, 999001);
    }

    expect(res!.status).toBe(200);
    expect(res!.headers.get('content-type')).toContain('text/csv');
    expect(res!.headers.get('content-disposition')).toContain('providers-costs.csv');
    expect(text.startsWith('\uFEFF')).toBe(true);
    expect(text.split('\r\n')[0]).toBe('\uFEFFТип,Название,Хост,Страна,Кабинет,Месячная сумма,Валюта,Периодичность,День оплаты,Месяц оплаты,Ближайший платёж,Клиентов за месяц,Трафик за месяц (байт)');
    expect(text).toContain('cabinet.example');
    expect(text).toContain("'=1+1");
    expect(text).toContain('499.5');
    expect(text).toContain('1,12345');
    expect(text).not.toContain('user:secret');
    expect(text).not.toContain('query-secret');
    expect(text).not.toContain('csv-login');
    expect(text).not.toContain('csv-password');

    AuthService.saveGuestSettings({ enabled: true, username: 'providers_guest', password: 'GuestPassword123!' });
    const guest = AuthService.loginWithTotp('providers_guest', 'GuestPassword123!') as { token: string };
    const guestRes = await env.request('/api/providers/export.csv', { headers: { Authorization: `Bearer ${guest.token}` } });
    expect(guestRes.status).toBe(403);
  });
});

describe('напоминания в Telegram', () => {
  it('шлёт накануне и в день платежа один раз, после часа напоминания', async () => {
    await enableTelegram();
    const fetchMock = stubTelegram(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    await admin.api(`/api/providers/node/${nodeId}`, 'PUT', { url: 'https://cabinet.example/', login: 'u', password: 'topsecret', amount: 500, pay_day: 15 });

    // до настроенного часа (06:00 UTC) — тишина
    expect(await ProviderService.tick(utc('2026-11-14T05:00:00'))).toBe(0);
    // за 2 дня — не напоминаем
    expect(await ProviderService.tick(utc('2026-11-13T07:00:00'))).toBe(0);
    // накануне
    expect(await ProviderService.tick(utc('2026-11-14T07:00:00'))).toBe(1);
    // повторный запуск в тот же день не дублирует
    expect(await ProviderService.tick(utc('2026-11-14T12:00:00'))).toBe(0);
    // в день платежа
    expect(await ProviderService.tick(utc('2026-11-15T06:30:00'))).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const bodies = fetchMock.mock.calls.map((c: any) => JSON.parse(c[1].body).text as string);
    expect(bodies[0]).toContain('Завтра (15.11)');
    expect(bodies[1]).toContain('Сегодня (15.11)');
    expect(bodies[0]).toContain('Нода Хельсинки');
    expect(bodies.join('\n')).not.toContain('topsecret');
    expect(bodies.join('\n')).not.toContain('login');

    // платёж ежемесячный: следующее напоминание — в декабре
    expect(await ProviderService.tick(utc('2026-12-14T07:00:00'))).toBe(1);
  });

  it('если Telegram не принял сообщение, напоминание повторится при следующем запуске', async () => {
    await enableTelegram();
    let fail = true;
    stubTelegram(async () => (fail
      ? new Response(JSON.stringify({ ok: false, description: 'boom' }), { status: 500 })
      : new Response(JSON.stringify({ ok: true }), { status: 200 })));
    await admin.api(`/api/providers/panel/0`, 'PUT', { pay_day: 15 });
    expect(await ProviderService.tick(utc('2026-11-14T07:00:00'))).toBe(0);
    fail = false;
    expect(await ProviderService.tick(utc('2026-11-14T07:15:00'))).toBe(1);
  });

  it('ничего не шлёт, если напоминания или Telegram выключены, и учитывает свои дни', async () => {
    const fetchMock = stubTelegram(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    await admin.api(`/api/providers/panel/0`, 'PUT', { pay_day: 15 });
    expect(await ProviderService.tick(utc('2026-11-14T07:00:00'))).toBe(0); // Telegram не настроен

    await enableTelegram();
    ProviderService.saveSettings({ remind_enabled: false, remind_days: [1, 0], remind_hour: 6 });
    expect(await ProviderService.tick(utc('2026-11-14T07:00:00'))).toBe(0);

    ProviderService.saveSettings({ remind_enabled: true, remind_days: [3], remind_hour: 6 });
    expect(await ProviderService.tick(utc('2026-11-14T07:00:00'))).toBe(0);
    expect(await ProviderService.tick(utc('2026-11-12T07:00:00'))).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('напоминание за 30 дней приходит, даже если ближе есть другой платёж (#90)', async () => {
    await enableTelegram();
    const fetchMock = stubTelegram(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    ProviderService.saveSettings({ remind_enabled: true, remind_days: [30, 1], remind_hour: 6 });
    await admin.api(`/api/providers/panel/0`, 'PUT', { pay_day: 15 });
    // 13 февраля ближайший платёж — 15 февраля (через 2 дня), но ровно через 30 дней — 15 марта
    expect(await ProviderService.tick(utc('2027-02-13T07:00:00'))).toBe(1);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).text).toContain('15.03');
    // повторный запуск в тот же день не дублирует
    expect(await ProviderService.tick(utc('2027-02-13T09:00:00'))).toBe(0);
    // накануне февральского платежа — своё напоминание
    expect(await ProviderService.tick(utc('2027-02-14T07:00:00'))).toBe(1);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).text).toContain('15.02');
  });

  it('смена даты платежа сбрасывает отметки об отправленных напоминаниях', async () => {
    await enableTelegram();
    stubTelegram(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    await admin.api(`/api/providers/panel/0`, 'PUT', { pay_day: 15 });
    expect(await ProviderService.tick(utc('2026-11-14T07:00:00'))).toBe(1);
    await admin.api(`/api/providers/panel/0`, 'PUT', { pay_day: 15, amount: 100 });
    expect(await ProviderService.tick(utc('2026-11-14T08:00:00'))).toBe(1);
  });
});
