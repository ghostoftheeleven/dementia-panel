import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ProvidersView, RemindersCard } from './ProvidersView';
import { api } from '../api';
import type { ProviderItem, ProvidersData } from '../types';

vi.mock('../api', () => ({
  api: {
    getProviders: vi.fn(),
    getProviderAnalytics: vi.fn(),
    saveProvider: vi.fn(),
    getProviderPassword: vi.fn(),
    saveProviderSettings: vi.fn(),
  },
}));

const item = (patch: Partial<ProviderItem> = {}): ProviderItem => ({
  target_type: 'node', target_id: 1, name: 'Нода Хельсинки', host: '192.0.2.50', country: null,
  url: null, login: null, password_saved: false, amount: null, currency: 'RUB', pay_day: null, pay_month: null,
  next_due: null, days_left: null, ...patch,
});

const data = (items: ProviderItem[], telegram_ready = true): ProvidersData => ({
  items, telegram_ready, settings: { remind_enabled: true, remind_days: [1, 0], remind_hour: 6 },
});

describe('ProvidersView', () => {
  it('фильтрует сроки и сохраняет черновик при переключении', async () => {
    vi.mocked(api.getProviders).mockResolvedValue(data([item({ password_saved: true }), item({ name: 'Рига', target_id: 2, days_left: 2, next_due: '2026-12-26' })]));
    vi.mocked(api.getProviderPassword).mockResolvedValueOnce('preview-secret');
    render(<ProvidersView />);
    fireEvent.click(await screen.findByRole('button', { name: /Нода Хельсинки/ }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Логин' }), { target: { value: 'draft' } });
    fireEvent.click(screen.getByRole('button', { name: 'Показать пароль' }));
    expect(await screen.findByDisplayValue('preview-secret')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: /В течение недели/ }));
    expect(screen.queryByRole('article', { name: 'Нода Хельсинки' })).toBeNull();
    expect(screen.getByRole('article', { name: 'Рига' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: /Все объекты/ }));
    expect(screen.getByRole('textbox', { name: 'Логин' })).toHaveValue('draft');
    expect(screen.queryByDisplayValue('preview-secret')).toBeNull();
    expect(screen.getByRole('button', { name: 'Показать пароль' })).toBeVisible();
  });
  it('показывает карточку на каждый сервер и предупреждает, что Telegram не настроен', async () => {
    vi.mocked(api.getProviders).mockResolvedValue(data([item({ target_type: 'panel', target_id: 0, name: 'Панель', host: null }), item()], false));
    render(<ProvidersView />);
    expect(await screen.findByRole('article', { name: 'Панель' })).toBeInTheDocument();
    expect(screen.getByRole('article', { name: 'Нода Хельсинки' })).toBeInTheDocument();
    expect(screen.getByText(/Telegram не настроен или выключен/)).toBeInTheDocument();
  });

  it('сохраняет введённые данные; пароль уходит, только если его меняли', async () => {
    vi.mocked(api.getProviders).mockResolvedValue(data([item()]));
    vi.mocked(api.saveProvider).mockResolvedValue([item({ login: 'me', amount: 500, pay_day: 15, next_due: '2026-11-15', days_left: 1 })]);
    render(<ProvidersView />);
    const card = await screen.findByRole('article', { name: 'Нода Хельсинки' });
    const save = Array.from(card.querySelectorAll('button')).find((b) => b.textContent?.includes('Сохранить'))!;
    expect(save).toBeDisabled();

    const get = (label: string) => card.querySelector<HTMLInputElement>(`[id$="${label}"]`)!;
    fireEvent.change(get('-login'), { target: { value: 'me' } });
    fireEvent.change(get('-amount'), { target: { value: '500' } });
    fireEvent.change(get('-day'), { target: { value: '15' } });
    fireEvent.click(save);

    await waitFor(() => expect(api.saveProvider).toHaveBeenCalledTimes(1));
    const [type, id, body] = vi.mocked(api.saveProvider).mock.calls[0];
    expect(type).toBe('node');
    expect(id).toBe(1);
    expect(body).toMatchObject({ login: 'me', amount: '500', pay_day: '15', pay_month: '', currency: 'RUB' });
    expect(body).not.toHaveProperty('password');
    expect(await screen.findByText(/Платёж: завтра, 15 ноября/)).toBeInTheDocument();
  });

  it('просмотр сохранённого пароля не помечает карточку изменённой и не отправляет пароль (#89)', async () => {
    vi.mocked(api.saveProvider).mockReset();
    vi.mocked(api.getProviders).mockResolvedValue(data([item({ login: 'me', password_saved: true })]));
    vi.mocked(api.getProviderPassword).mockResolvedValue('old-secret');
    vi.mocked(api.saveProvider).mockResolvedValue([item({ login: 'me2', password_saved: true })]);
    render(<ProvidersView />);
    const card = await screen.findByRole('article', { name: 'Нода Хельсинки' });
    const save = Array.from(card.querySelectorAll('button')).find((b) => b.textContent?.includes('Сохранить'))!;
    const field = card.querySelector<HTMLInputElement>('[id$="-password"]')!;

    fireEvent.click(screen.getByRole('button', { name: /Нода Хельсинки/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Показать пароль' }));
    await waitFor(() => expect(field.value).toBe('old-secret'));
    expect(field.type).toBe('text');
    expect(save).toBeDisabled();

    // Другая правка: пароль, который только просматривали, в запрос не попадает
    fireEvent.change(card.querySelector<HTMLInputElement>('[id$="-login"]')!, { target: { value: 'me2' } });
    fireEvent.click(save);
    await waitFor(() => expect(api.saveProvider).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.saveProvider).mock.calls[0][2]).not.toHaveProperty('password');
  });

  it('переводит час UTC в локальное время по правилам DST на актуальную дату', () => {
    const settings = data([]).settings;
    const view = (now: Date) => (
      <RemindersCard settings={settings} telegramReady onSaved={() => {}} now={now} timeZone="America/New_York" />
    );
    const { rerender } = render(view(new Date('2026-01-15T12:00:00Z')));
    expect(screen.getByLabelText('Во сколько присылать')).toHaveTextContent('06:00 UTC (у вас 01:00)');

    rerender(view(new Date('2026-07-15T12:00:00Z')));
    expect(screen.getByLabelText('Во сколько присылать')).toHaveTextContent('06:00 UTC (у вас 02:00)');
  });

  it('показывает минуты для дробного смещения часового пояса', () => {
    render(
      <RemindersCard
        settings={data([]).settings}
        telegramReady
        onSaved={() => {}}
        now={new Date('2026-12-13T12:00:00Z')}
        timeZone="Asia/Kathmandu"
      />
    );
    expect(screen.getByLabelText('Во сколько присылать')).toHaveTextContent('06:00 UTC (у вас 11:45)');
  });

  it('изменённый после просмотра пароль отправляется', async () => {
    vi.mocked(api.saveProvider).mockReset();
    vi.mocked(api.getProviders).mockResolvedValue(data([item({ password_saved: true })]));
    vi.mocked(api.getProviderPassword).mockResolvedValue('old-secret');
    vi.mocked(api.saveProvider).mockResolvedValue([item({ password_saved: true })]);
    render(<ProvidersView />);
    const card = await screen.findByRole('article', { name: 'Нода Хельсинки' });
    const field = card.querySelector<HTMLInputElement>('[id$="-password"]')!;
    fireEvent.click(screen.getByRole('button', { name: /Нода Хельсинки/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Показать пароль' }));
    await waitFor(() => expect(field.value).toBe('old-secret'));
    fireEvent.change(field, { target: { value: 'new-secret' } });
    fireEvent.click(Array.from(card.querySelectorAll('button')).find((b) => b.textContent?.includes('Сохранить'))!);
    await waitFor(() => expect(api.saveProvider).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.saveProvider).mock.calls[0][2]).toMatchObject({ password: 'new-secret' });
  });
});

it('разделяет валюты и показывает стоимость измеренного трафика ноды', async () => {
  vi.mocked(api.getProviders).mockResolvedValue(data([
    item({ amount: 100, currency: 'USD', month_usage: { clients: 2, bytes: 1e12 } }),
    item({ target_id: 2, amount: 10, currency: 'EUR', pay_month: 2 }),
  ]));
  render(<ProvidersView />);
  expect(await screen.findAllByText(/в год/, { selector: 'p' })).toHaveLength(2);
  expect(screen.getByText(/за клиента/)).toHaveTextContent(/50.*за клиента.*100.*за ТБ/);
});

it('скрывает строку ближайшего платежа, когда показан календарь платежей', async () => {
  const upcoming = item({ amount: 500, pay_day: 15, next_due: '2026-12-25', days_left: 2 });
  vi.mocked(api.getProviders).mockResolvedValue(data([upcoming]));
  vi.mocked(api.getProviderAnalytics).mockResolvedValueOnce({
    budgets: { RUB: null, USD: null, EUR: null },
    currency_summary: [],
    calendar: [{
      date: '2026-12-25',
      days_left: 2,
      target_type: 'node',
      target_id: 1,
      name: 'Нода Хельсинки',
      amount: 500,
      charge_amount: 500,
      currency: 'RUB',
      is_annual: false,
    }],
    monthly_trend: [],
    price_history: [],
  });
  const { unmount } = render(<ProvidersView />);
  expect(await screen.findByText('Календарь платежей (90 дней)')).toBeVisible();
  expect(screen.queryByText(/Ближайший платёж/)).toBeNull();
  unmount();

  vi.mocked(api.getProviderAnalytics).mockResolvedValueOnce({
    budgets: { RUB: null, USD: null, EUR: null },
    currency_summary: [],
    calendar: [],
    monthly_trend: [],
    price_history: [],
  });
  render(<ProvidersView />);
  expect(await screen.findByText(/Ближайший платёж/)).toBeVisible();
});
