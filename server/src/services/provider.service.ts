import { db, getSetting, setSetting, transaction } from '../db/index.js';
import { decryptSecret, encryptSecret } from './secrets.service.js';
import { TelegramService } from './telegram.service.js';
import { MigrationService } from './migration.service.js';
import { HttpError } from '../utils/http.js';
import {
  cleanSecret, cleanText, daysBetween, DEFAULT_REMIND_DAYS, DEFAULT_REMIND_HOUR_UTC, isoDate, nextDueDate, PROVIDER_CURRENCIES, reminderText,
  validateAmount, validateCabinetUrl, validatePayDay, validatePayMonth, validateRemindDays,
} from '../utils/providers.js';

export type ProviderTargetType = 'panel' | 'node' | 'bridge';

export interface ProviderItem {
  target_type: ProviderTargetType;
  target_id: number;
  name: string;
  host: string | null;
  country: string | null;
  url: string | null;
  login: string | null;
  password_saved: boolean;
  amount: number | null;
  currency: string;
  pay_day: number | null;
  pay_month: number | null;
  next_due: string | null;
  days_left: number | null;
  month_usage?: { bytes: number; clients: number };
}

export interface ProviderSettings {
  remind_enabled: boolean;
  remind_days: number[];
  remind_hour: number;
}

export type ProviderBudgets = Record<'RUB' | 'USD' | 'EUR', number | null>;

export interface ProviderCurrencySummary {
  currency: 'RUB' | 'USD' | 'EUR';
  monthly_total: number;
  annual_forecast: number;
  budget: number | null;
  budget_percent: number | null;
  over_budget: boolean;
  item_count: number;
}

export interface ProviderCalendarEvent {
  date: string; // YYYY-MM-DD
  days_left: number;
  target_type: ProviderTargetType;
  target_id: number;
  name: string;
  amount: number | null; // месячная сумма
  charge_amount: number | null; // сумма списания (amount * 12 для годовых, amount для месячных)
  currency: string;
  is_annual: boolean;
}

export interface ProviderMonthlyTrendPoint {
  month: string; // YYYY-MM
  totals: Record<string, number>; // по валютам, не складывая разные валюты
}

export interface ProviderPriceHistoryEntry {
  id: number;
  target_type: ProviderTargetType;
  target_id: number;
  target_name: string;
  amount: number | null;
  currency: string;
  recorded_at: string;
}

export interface ProviderAnalytics {
  budgets: ProviderBudgets;
  currency_summary: ProviderCurrencySummary[];
  calendar: ProviderCalendarEvent[];
  monthly_trend: ProviderMonthlyTrendPoint[];
  price_history: ProviderPriceHistoryEntry[];
}

interface AccountRow {
  target_type: ProviderTargetType;
  target_id: number;
  url: string | null;
  login: string | null;
  password: string | null;
  amount: number | null;
  currency: string;
  pay_day: number | null;
  pay_month: number | null;
}

interface PriceHistoryRow {
  id: number;
  target_type: ProviderTargetType;
  target_id: number;
  amount: number | null;
  currency: string;
  recorded_at: string;
}

const EMPTY_BUDGETS: ProviderBudgets = { RUB: null, USD: null, EUR: null };
const BUDGETS_KEY = 'providers_budgets';

function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function round1(value: number): number {
  return Math.round((value + Number.EPSILON) * 10) / 10;
}

function timestampMs(value: string): number {
  const iso = value.includes('T') ? value : value.replace(' ', 'T');
  const withZone = /(?:Z|[+-]\d{2}:?\d{2})$/.test(iso) ? iso : `${iso}Z`;
  return Date.parse(withZone);
}

function targetKey(type: ProviderTargetType, id: number): string {
  return `${type}:${id}`;
}

function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function parseTargetType(value: string): ProviderTargetType {
  if (value === 'panel' || value === 'node' || value === 'bridge') return value;
  throw new HttpError(404, 'Неизвестный тип сервера');
}

export class ProviderService {
  static getSettings(): ProviderSettings {
    let days = DEFAULT_REMIND_DAYS;
    try { days = validateRemindDays(JSON.parse(getSetting('providers_remind_days') ?? 'null') ?? DEFAULT_REMIND_DAYS); } catch { /* прежние по умолчанию */ }
    const hour = Number(getSetting('providers_remind_hour') ?? DEFAULT_REMIND_HOUR_UTC);
    return {
      remind_enabled: getSetting('providers_remind_enabled') !== '0',
      remind_days: days,
      remind_hour: Number.isInteger(hour) && hour >= 0 && hour <= 23 ? hour : DEFAULT_REMIND_HOUR_UTC,
    };
  }

  static saveSettings(input: { remind_enabled?: unknown; remind_days?: unknown; remind_hour?: unknown }): ProviderSettings {
    try {
      if (typeof input.remind_enabled !== 'boolean') throw new Error('Некорректные настройки напоминаний');
      const days = validateRemindDays(input.remind_days);
      const hour = Number(input.remind_hour);
      if (!Number.isInteger(hour) || hour < 0 || hour > 23) throw new Error('Час напоминания (UTC) — число от 0 до 23');
      setSetting('providers_remind_enabled', input.remind_enabled ? '1' : '0');
      setSetting('providers_remind_days', JSON.stringify(days));
      setSetting('providers_remind_hour', String(hour));
    } catch (err) {
      throw new HttpError(400, err instanceof Error ? err.message : 'Некорректные настройки');
    }
    return this.getSettings();
  }

  static getBudgets(): ProviderBudgets {
    const budgets: ProviderBudgets = { ...EMPTY_BUDGETS };
    let raw: Record<string, unknown> | null = null;
    try {
      raw = JSON.parse(getSetting(BUDGETS_KEY) ?? 'null') as Record<string, unknown> | null;
    } catch {
      raw = null;
    }
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      for (const currency of PROVIDER_CURRENCIES) {
        const value = Number(raw[currency]);
        if (Number.isFinite(value) && value > 0 && value <= 100_000_000) budgets[currency] = round2(value);
      }
    }
    return budgets;
  }

  static saveBudgets(input: Record<string, unknown>): ProviderBudgets {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new HttpError(400, 'Некорректные бюджеты');
    const budgets: ProviderBudgets = { ...EMPTY_BUDGETS };
    for (const currency of PROVIDER_CURRENCIES) {
      const value = input[currency];
      if (value === undefined || value === null || value === '') continue;
      const amount = typeof value === 'number' ? value : typeof value === 'string' ? Number(value.replace(',', '.')) : NaN;
      if (!Number.isFinite(amount) || amount <= 0 || amount > 100_000_000) {
        throw new HttpError(400, `Бюджет ${currency}: число больше 0 и не больше 100 000 000`);
      }
      budgets[currency] = round2(amount);
    }
    setSetting(BUDGETS_KEY, JSON.stringify(budgets));
    return budgets;
  }

  /** Панель, мосты и ноды (без нод партнёров) — всё, за что администратор платит провайдеру */
  private static targets(): Array<{ type: ProviderTargetType; id: number; name: string; host: string | null; country: string | null }> {
    const nodes = db.prepare('SELECT id, name, host, country FROM servers WHERE remote_panel_id IS NULL ORDER BY id').all() as Array<{ id: number; name: string; host: string; country: string | null }>;
    const bridges = db.prepare('SELECT id, name, host, country FROM bridges ORDER BY id').all() as Array<{ id: number; name: string; host: string; country: string | null }>;
    return [
      { type: 'panel', id: 0, name: 'Панель', host: null, country: null },
      ...nodes.map((n) => ({ type: 'node' as const, id: n.id, name: n.name, host: n.host, country: n.country })),
      ...bridges.map((b) => ({ type: 'bridge' as const, id: b.id, name: b.name, host: b.host, country: b.country })),
    ];
  }

  private static accounts(): Map<string, AccountRow> {
    const rows = db.prepare('SELECT * FROM provider_accounts').all() as unknown as AccountRow[];
    return new Map(rows.map((r) => [`${r.target_type}:${r.target_id}`, r]));
  }

  static list(now = new Date()): ProviderItem[] {
    const accounts = this.accounts();
    const usage = db.prepare(`
      SELECT server_id, SUM(bytes) AS bytes, COUNT(*) AS clients FROM node_month_usage
      WHERE month=? GROUP BY server_id
    `).all(now.toISOString().slice(0, 7)) as { server_id: number; bytes: number; clients: number }[];
    const byServer = new Map(usage.map(({ server_id, bytes, clients }) => [server_id, { bytes, clients }]));
    return this.targets().map((t) => {
      const a = accounts.get(`${t.type}:${t.id}`);
      let nextDue: string | null = null;
      let daysLeft: number | null = null;
      if (a?.pay_day) {
        const due = nextDueDate(now, a.pay_day, a.pay_month);
        nextDue = isoDate(due);
        daysLeft = daysBetween(now, due);
      }
      return {
        target_type: t.type, target_id: t.id, name: t.name, host: t.host, country: t.country,
        url: a?.url ?? null, login: a?.login ?? null, password_saved: Boolean(a?.password),
        amount: a?.amount ?? null, currency: a?.currency ?? 'RUB', pay_day: a?.pay_day ?? null, pay_month: a?.pay_month ?? null,
        next_due: nextDue, days_left: daysLeft,
        ...(t.type === 'node' && { month_usage: byServer.get(t.id) ?? { bytes: 0, clients: 0 } }),
      };
    });
  }

  private static assertTarget(type: ProviderTargetType, id: number): void {
    if (type === 'panel') {
      if (id !== 0) throw new HttpError(404, 'Сервер не найден');
      return;
    }
    const table = type === 'node' ? 'servers' : 'bridges';
    const extra = type === 'node' ? ' AND remote_panel_id IS NULL' : '';
    if (!db.prepare(`SELECT 1 FROM ${table} WHERE id = ?${extra}`).get(id)) throw new HttpError(404, 'Сервер не найден');
  }

  /**
   * Сохраняет данные кабинета. `password`: не передан — без изменений, пустая строка/null — стереть.
   * Если после сохранения ничего не заполнено, запись удаляется.
   */
  static save(type: ProviderTargetType, id: number, input: Record<string, unknown>): void {
    this.assertTarget(type, id);
    let url: string | null; let login: string | null; let amount: number | null; let payDay: number | null; let payMonth: number | null;
    let password: string | null | undefined;
    let currency = 'RUB';
    try {
      url = validateCabinetUrl(input.url);
      login = cleanText(input.login, 200, 'Логин');
      amount = validateAmount(input.amount);
      payDay = validatePayDay(input.pay_day);
      payMonth = validatePayMonth(input.pay_month);
      if (payMonth && !payDay) throw new Error('Укажите день платежа');
      if (input.currency !== undefined && input.currency !== null) {
        if (!PROVIDER_CURRENCIES.includes(input.currency as never)) throw new Error('Валюта: RUB, USD или EUR');
        currency = input.currency as string;
      }
      if (input.password !== undefined) password = cleanSecret(input.password, 500, 'Пароль');
    } catch (err) {
      throw new HttpError(400, err instanceof Error ? err.message : 'Некорректные данные');
    }
    const existing = db.prepare('SELECT password, amount, currency FROM provider_accounts WHERE target_type = ? AND target_id = ?')
      .get(type, id) as { password: string | null; amount: number | null; currency: string } | undefined;
    const storedPassword = password === undefined ? (existing?.password ?? null) : encryptSecret(password);
    if (!url && !login && !storedPassword && amount === null && !payDay) {
      this.remove(type, id);
      return;
    }
    transaction(() => {
      db.prepare(`INSERT INTO provider_accounts (target_type, target_id, url, login, password, amount, currency, pay_day, pay_month, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
        ON CONFLICT(target_type, target_id) DO UPDATE SET url = excluded.url, login = excluded.login, password = excluded.password,
          amount = excluded.amount, currency = excluded.currency, pay_day = excluded.pay_day, pay_month = excluded.pay_month, updated_at = excluded.updated_at`)
        .run(type, id, url, login, storedPassword, amount, currency, payDay, payMonth);
      if (amount !== (existing?.amount ?? null) || (amount !== null && currency !== (existing?.currency ?? 'RUB'))) {
        db.prepare('INSERT INTO provider_price_history (target_type, target_id, amount, currency) VALUES (?, ?, ?, ?)')
          .run(type, id, amount, currency);
      }
      // Дата изменилась — старые отметки «напоминание отправлено» больше не нужны
      db.prepare('DELETE FROM provider_reminders WHERE target_type = ? AND target_id = ?').run(type, id);
    });
  }

  static remove(type: ProviderTargetType, id: number): void {
    transaction(() => {
      const existing = db.prepare('SELECT amount, currency FROM provider_accounts WHERE target_type = ? AND target_id = ?')
        .get(type, id) as { amount: number | null; currency: string } | undefined;
      db.prepare('DELETE FROM provider_accounts WHERE target_type = ? AND target_id = ?').run(type, id);
      if (existing && existing.amount !== null) {
        db.prepare('INSERT INTO provider_price_history (target_type, target_id, amount, currency) VALUES (?, ?, NULL, ?)')
          .run(type, id, existing.currency);
      }
      db.prepare('DELETE FROM provider_reminders WHERE target_type = ? AND target_id = ?').run(type, id);
    });
  }

  static revealPassword(type: ProviderTargetType, id: number): string {
    const row = db.prepare('SELECT password FROM provider_accounts WHERE target_type = ? AND target_id = ?').get(type, id) as { password: string | null } | undefined;
    const password = decryptSecret(row?.password ?? null);
    if (!password) throw new HttpError(404, 'Пароль не сохранён');
    return password;
  }

  private static calendar(items: ProviderItem[], now: Date): ProviderCalendarEvent[] {
    const events: ProviderCalendarEvent[] = [];
    const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    for (const item of items) {
      if (!item.pay_day) continue;
      for (let daysLeft = 0; daysLeft <= 90; daysLeft++) {
        const date = new Date(today + daysLeft * 86400000);
        const due = nextDueDate(date, item.pay_day, item.pay_month);
        if (isoDate(due) !== isoDate(date)) continue;
        const isAnnual = item.pay_month !== null;
        events.push({
          date: isoDate(date),
          days_left: daysLeft,
          target_type: item.target_type,
          target_id: item.target_id,
          name: item.name,
          amount: item.amount,
          charge_amount: item.amount === null ? null : isAnnual ? round2(item.amount * 12) : item.amount,
          currency: item.currency,
          is_annual: isAnnual,
        });
      }
    }
    return events.sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name, 'ru'));
  }

  private static monthlyTrend(now: Date): ProviderMonthlyTrendPoint[] {
    const rows = db.prepare('SELECT id, target_type, target_id, amount, currency, recorded_at FROM provider_price_history ORDER BY id')
      .all() as unknown as PriceHistoryRow[];
    const grouped = new Map<string, Array<PriceHistoryRow & { time: number }>>();
    const currentMonth = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
    const currentMonthStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
    const currentMonthEnd = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1) - 1;
    const keysWithCurrentHistory = new Set<string>();

    for (const row of rows) {
      const time = timestampMs(row.recorded_at);
      if (!Number.isFinite(time)) continue;
      const key = targetKey(row.target_type, row.target_id);
      if (time >= currentMonthStart && time <= currentMonthEnd) keysWithCurrentHistory.add(key);
      const list = grouped.get(key) ?? [];
      list.push({ ...row, time });
      grouped.set(key, list);
    }
    for (const list of grouped.values()) list.sort((a, b) => (a.time - b.time) || (a.id - b.id));

    const points: ProviderMonthlyTrendPoint[] = [];
    for (let offset = 11; offset >= 0; offset--) {
      const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - offset, 1));
      const year = start.getUTCFullYear();
      const month = start.getUTCMonth();
      const monthEnd = Date.UTC(year, month + 1, 1) - 1;
      const monthKey = `${year}-${String(month + 1).padStart(2, '0')}`;
      const states = new Map<string, { amount: number | null; currency: string }>();

      for (const [key, list] of grouped) {
        let latest: (PriceHistoryRow & { time: number }) | null = null;
        for (const row of list) {
          if (row.time > monthEnd) break;
          latest = row;
        }
        if (latest) states.set(key, { amount: latest.amount, currency: latest.currency });
      }

      if (monthKey === currentMonth) {
        const accounts = db.prepare('SELECT target_type, target_id, amount, currency FROM provider_accounts')
          .all() as Array<{ target_type: ProviderTargetType; target_id: number; amount: number | null; currency: string }>;
        for (const account of accounts) {
          const key = targetKey(account.target_type, account.target_id);
          if (!keysWithCurrentHistory.has(key)) states.set(key, { amount: account.amount, currency: account.currency });
        }
      }

      const totals: Record<string, number> = {};
      for (const state of states.values()) {
        if (state.amount === null) continue;
        totals[state.currency] = round2((totals[state.currency] ?? 0) + state.amount);
      }
      points.push({ month: monthKey, totals });
    }
    return points;
  }

  private static priceHistory(): ProviderPriceHistoryEntry[] {
    const rows = db.prepare(`
      SELECT id, target_type, target_id, amount, currency, recorded_at
      FROM provider_price_history
      ORDER BY recorded_at DESC, id DESC
      LIMIT 100
    `).all() as unknown as PriceHistoryRow[];
    const names = new Map(this.targets().map((target) => [targetKey(target.type, target.id), target.name]));
    return rows.map((row) => ({
      id: row.id,
      target_type: row.target_type,
      target_id: row.target_id,
      target_name: names.get(targetKey(row.target_type, row.target_id)) ?? 'Удалённый объект',
      amount: row.amount,
      currency: row.currency,
      recorded_at: row.recorded_at,
    }));
  }

  static analytics(now = new Date()): ProviderAnalytics {
    const items = this.list(now);
    const budgets = this.getBudgets();
    const currencySummary = PROVIDER_CURRENCIES.map((currency): ProviderCurrencySummary => {
      const paid = items.filter((item) => item.currency === currency && item.amount !== null);
      const monthlyTotal = round2(paid.reduce((sum, item) => sum + (item.amount ?? 0), 0));
      const budget = budgets[currency];
      return {
        currency,
        monthly_total: monthlyTotal,
        annual_forecast: round2(monthlyTotal * 12),
        budget,
        budget_percent: budget ? round1((monthlyTotal / budget) * 100) : null,
        over_budget: budget !== null && monthlyTotal > budget,
        item_count: paid.length,
      };
    }).filter((summary) => summary.item_count > 0 || summary.budget !== null);

    return {
      budgets,
      currency_summary: currencySummary,
      calendar: this.calendar(items, now),
      monthly_trend: this.monthlyTrend(now),
      price_history: this.priceHistory(),
    };
  }

  static exportCsv(now = new Date()): string {
    const typeNames: Record<ProviderTargetType, string> = { panel: 'Панель', node: 'Нода', bridge: 'Мост' };
    const rows = this.list(now).map((item) => {
      let cabinet = '';
      if (item.url) {
        try { cabinet = new URL(item.url).hostname; } catch { cabinet = ''; }
      }
      return [
        typeNames[item.target_type],
        item.name,
        item.host,
        item.country,
        cabinet,
        item.amount,
        item.amount === null ? '' : item.currency,
        item.pay_day === null ? '' : item.pay_month === null ? 'Ежемесячно' : 'Ежегодно',
        item.pay_day,
        item.pay_month,
        item.next_due,
        item.target_type === 'node' ? item.month_usage?.clients ?? 0 : '',
        item.target_type === 'node' ? item.month_usage?.bytes ?? 0 : '',
      ];
    });
    const header = ['Тип', 'Название', 'Хост', 'Страна', 'Кабинет', 'Месячная сумма', 'Валюта', 'Периодичность', 'День оплаты', 'Месяц оплаты', 'Ближайший платёж', 'Клиентов за месяц', 'Трафик за месяц (байт)'];
    return `\uFEFF${[header, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
  }

  /**
   * Отправляет в Telegram напоминания, срок которых наступил: за N дней до платежа (по умолчанию накануне и в день платежа),
   * начиная с настроенного часа UTC. Каждое напоминание уходит один раз; при ошибке Telegram повторяется при следующем запуске.
   */
  static async tick(now = new Date()): Promise<number> {
    const settings = this.getSettings();
    if (!settings.remind_enabled || MigrationService.isBackgroundPaused()) return 0;
    if (now.getUTCHours() < settings.remind_hour) return 0;
    const items = this.list(now);

    db.prepare("DELETE FROM provider_reminders WHERE due_date < date('now', '-60 days')").run();
    // Записи удалённых серверов не нужны (id в SQLite не переиспользуются, но таблица не должна пухнуть)
    const live = new Set(items.map((i) => `${i.target_type}:${i.target_id}`));
    for (const row of db.prepare('SELECT target_type, target_id FROM provider_accounts').all() as Array<{ target_type: ProviderTargetType; target_id: number }>) {
      if (!live.has(`${row.target_type}:${row.target_id}`)) this.remove(row.target_type, row.target_id);
    }

    let sent = 0;
    const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    for (const item of items) {
      if (!item.pay_day) continue;
      // Для каждого интервала N — есть ли платёж ровно через N дней. Смотреть только на ближайший платёж нельзя:
      // при «за 30 дней» напоминание о следующем месяце выпадало бы, пока не прошёл текущий (#90)
      for (const daysBefore of settings.remind_days) {
        const target = new Date(today + daysBefore * 86400000);
        const due = isoDate(nextDueDate(target, item.pay_day, item.pay_month));
        if (due !== isoDate(target)) continue;
        const done = db.prepare('SELECT 1 FROM provider_reminders WHERE target_type = ? AND target_id = ? AND due_date = ? AND days_before = ?')
          .get(item.target_type, item.target_id, due, daysBefore);
        if (done) continue;
        const text = reminderText({
          name: item.name, host: item.host, daysLeft: daysBefore, due: new Date(`${due}T00:00:00Z`),
          amount: item.amount, currency: item.currency, url: item.url,
        });
        if (!(await TelegramService.notify(text))) continue;
        db.prepare('INSERT OR IGNORE INTO provider_reminders (target_type, target_id, due_date, days_before) VALUES (?, ?, ?, ?)')
          .run(item.target_type, item.target_id, due, daysBefore);
        sent++;
      }
    }
    return sent;
  }
}
