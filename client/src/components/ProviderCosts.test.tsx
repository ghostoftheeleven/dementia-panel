import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ProviderCosts } from './ProviderCosts';
import type { ProviderAnalytics, ProviderCalendarEvent, ProviderItem } from '../types';

const item = (patch: Partial<ProviderItem> = {}): ProviderItem => ({
  target_type: 'node',
  target_id: 1,
  name: 'Нода Хельсинки',
  host: '192.0.2.50',
  country: 'fi',
  url: 'https://panel.example.com',
  login: null,
  password_saved: false,
  amount: 100,
  currency: 'RUB',
  pay_day: 15,
  pay_month: null,
  next_due: null,
  days_left: null,
  ...patch,
});

const analytics = (patch: Partial<ProviderAnalytics> = {}): ProviderAnalytics => ({
  budgets: { RUB: null, USD: null, EUR: null },
  currency_summary: [],
  calendar: [],
  monthly_trend: [],
  price_history: [],
  ...patch,
});

const calendarEvent = (index: number, patch: Partial<ProviderCalendarEvent> = {}): ProviderCalendarEvent => ({
  date: `2026-12-${String(16 + index).padStart(2, '0')}`,
  days_left: index,
  target_type: 'node',
  target_id: index + 1,
  name: `Платёж ${index + 1}`,
  amount: 100,
  charge_amount: 100,
  currency: 'RUB',
  is_annual: false,
  ...patch,
});

describe('ProviderCosts', () => {
  it('раздельно показывает валюты и предупреждает о превышении бюджета', () => {
    render(
      <ProviderCosts
        items={[item(), item({ target_id: 2, amount: 40, currency: 'USD' })]}
        analytics={analytics({
          budgets: { RUB: 80, USD: 50, EUR: null },
          currency_summary: [
            { currency: 'RUB', monthly_total: 100, annual_forecast: 1200, budget: 80, budget_percent: 125, over_budget: true, item_count: 1 },
            { currency: 'USD', monthly_total: 40, annual_forecast: 480, budget: 50, budget_percent: 80, over_budget: false, item_count: 1 },
          ],
        })}
      />,
    );

    expect(screen.getAllByText(/100,00\s*₽\s*в месяц/u)[0]).toBeInTheDocument();
    expect(screen.getAllByText(/40,00\s*\$\s*в месяц/u)[0]).toBeInTheDocument();
    expect(screen.getByText('Превышение бюджета')).toBeInTheDocument();
    expect(screen.getByText(/использовано 125%/)).toHaveClass('text-bad');
    expect(screen.getByText(/1\s?200,00\s*₽/u)).toBeInTheDocument();
  });

  it('редактирует и сохраняет бюджеты по валютам', async () => {
    const onSaveBudgets = vi.fn().mockResolvedValue(undefined);
    render(
      <ProviderCosts
        items={[item()]}
        analytics={analytics({ budgets: { RUB: 80, USD: null, EUR: 200 } })}
        onSaveBudgets={onSaveBudgets}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Бюджеты' }));
    expect(screen.getByLabelText('Бюджет RUB в месяц')).toHaveValue('80');
    fireEvent.change(screen.getByLabelText('Бюджет RUB в месяц'), { target: { value: '90' } });
    fireEvent.change(screen.getByLabelText('Бюджет USD в месяц'), { target: { value: '50' } });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));

    await waitFor(() => expect(onSaveBudgets).toHaveBeenCalledWith({ RUB: '90', USD: '50', EUR: '200' }));
    await waitFor(() => expect(screen.queryByLabelText('Бюджет RUB в месяц')).toBeNull());
  });

  it('показывает календарь с годовой суммой списания и историю цен', async () => {
    const events = Array.from({ length: 6 }, (_, index) => calendarEvent(index + 1));
    events[0] = calendarEvent(1, {
      date: '2026-12-16',
      days_left: 0,
      name: 'Нода Берлин',
      amount: 100,
      charge_amount: 1200,
      currency: 'EUR',
      is_annual: true,
    });
    events.push(calendarEvent(7, { name: 'Седьмой платёж' }));

    render(
      <ProviderCosts
        items={[item()]}
        analytics={analytics({
          calendar: events,
          price_history: [
            { id: 1, target_type: 'node', target_id: 1, target_name: 'Нода Франкфурт', amount: 120, currency: 'EUR', recorded_at: '2026-11-01T10:00:00Z' },
            { id: 2, target_type: 'bridge', target_id: 2, target_name: 'Мост Амстердам', amount: null, currency: 'USD', recorded_at: '2026-11-02T10:00:00Z' },
          ],
        })}
      />,
    );

    expect(screen.getByText('Нода Берлин')).toBeInTheDocument();
    expect(screen.getByText(/сегодня/)).toBeInTheDocument();
    expect(screen.getByText(/1\s?200,00\s*€/u)).toBeInTheDocument();
    expect(screen.getByText('год')).toBeInTheDocument();
    expect(screen.queryByText('Седьмой платёж')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Показать все (7)' }));
    expect(await screen.findByText('Седьмой платёж')).toBeInTheDocument();

    expect(screen.getByText('История изменений цен')).toBeInTheDocument();
    expect(screen.getByText(/120,00\s*€/u)).toBeInTheDocument();
    expect(screen.getByText(/Снято/)).toBeInTheDocument();
    expect(screen.getByText(/Мост Амстердам/)).toBeInTheDocument();
  });

  it('переключает валюту графика динамики расходов', () => {
    render(
      <ProviderCosts
        items={[item()]}
        analytics={analytics({
          monthly_trend: [
            { month: '2026-11', totals: { RUB: 100, USD: 40 } },
            { month: '2026-12', totals: { RUB: 110, USD: 45 } },
          ],
        })}
      />,
    );

    expect(screen.getByRole('img', { name: 'Динамика расходов в RUB' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'USD' }));
    expect(screen.getByRole('img', { name: 'Динамика расходов в USD' })).toBeInTheDocument();
  });

  it('вызывает экспорт CSV по кнопке', async () => {
    const onExportCsv = vi.fn().mockResolvedValue(undefined);
    render(<ProviderCosts items={[item()]} analytics={analytics()} onExportCsv={onExportCsv} />);

    fireEvent.click(screen.getByRole('button', { name: /Скачать CSV/ }));
    await waitFor(() => expect(onExportCsv).toHaveBeenCalledTimes(1));
  });
});
