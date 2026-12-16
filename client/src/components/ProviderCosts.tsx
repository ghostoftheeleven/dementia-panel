import { SettingsHistory } from './SettingsHistory';
import { useMemo, useState } from 'react';
import { Download, Loader2 } from 'lucide-react';
import type { ProviderAnalytics, ProviderCalendarEvent, ProviderCurrency, ProviderItem, ProviderMonthlyTrendPoint } from '../types';
import { formatBytes } from '../utils';
import { useFeedback } from './ui/feedback-context';

const money = (value: number, currency: string) =>
  value.toLocaleString('ru-RU', { style: 'currency', currency, maximumFractionDigits: 2 });

const CURRENCIES: ProviderCurrency[] = ['RUB', 'USD', 'EUR'];
const MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
const MONTHS_SHORT = ['янв', 'фев', 'мар', 'апр', 'май', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];

type SaveBudgetsHandler = (budgets: Partial<Record<ProviderCurrency, number | string | null>>) => Promise<void> | void;
type ExportCsvHandler = () => Promise<void> | void;

type ProviderCostsProps = {
  items: ProviderItem[];
  analytics?: ProviderAnalytics | null;
  onSaveBudgets?: SaveBudgetsHandler;
  onExportCsv?: ExportCsvHandler;
};

function monthLabel(month: string, short = false): string {
  const index = Number(month.split('-')[1]) - 1;
  return (short ? MONTHS_SHORT : MONTHS)[index] ?? month;
}

function calendarDate(date: string): string {
  const [, month, day] = date.split('-').map(Number);
  return `${day} ${MONTHS[month - 1] ?? ''}`;
}

function calendarDistance(days: number): string {
  if (days === 0) return 'сегодня';
  if (days === 1) return 'завтра';
  return `через ${days} дн.`;
}

function historyDate(value: string): string {
  const iso = value.includes('T') ? value : value.replace(' ', 'T');
  const withZone = /(?:Z|[+-]\d{2}:?\d{2})$/.test(iso) ? iso : `${iso}Z`;
  const date = new Date(withZone);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function cabinetHost(url: string | null): string {
  if (!url) return 'Без кабинета';
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

function TrendChart({ points, currency }: { points: ProviderMonthlyTrendPoint[]; currency: string }) {
  const data = [...points].sort((a, b) => a.month.localeCompare(b.month)).slice(-12);
  const width = 360;
  const height = 132;
  const padX = 8;
  const padTop = 8;
  const padBottom = 22;
  const plotHeight = height - padTop - padBottom;
  const max = Math.max(...data.map((point) => point.totals[currency] ?? 0), 1);
  const slot = (width - padX * 2) / Math.max(data.length, 1);
  const barWidth = Math.max(8, slot - 6);

  return (
    <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-32 block select-none" role="img" aria-label={`Динамика расходов в ${currency}`}>
      <line x1={padX} x2={width - padX} y1={height - padBottom} y2={height - padBottom} stroke="var(--color-line)" strokeWidth="1" vectorEffect="non-scaling-stroke" />
      {data.map((point, index) => {
        const value = point.totals[currency] ?? 0;
        const barHeight = Math.max(value > 0 ? 2 : 0, (value / max) * plotHeight);
        const x = padX + index * slot + (slot - barWidth) / 2;
        const y = height - padBottom - barHeight;
        return (
          <g key={point.month}>
            <rect x={x} y={y} width={barWidth} height={barHeight} rx="2" fill="var(--color-brand)">
              <title>{`${monthLabel(point.month)}: ${money(value, currency)}`}</title>
            </rect>
            <text x={padX + index * slot + slot / 2} y={height - 7} textAnchor="middle" fontSize="9" fill="var(--color-faint)">
              {monthLabel(point.month, true)}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

export function ProviderCosts({ items, analytics = null, onSaveBudgets, onExportCsv }: ProviderCostsProps) {
  const { toast } = useFeedback();
  const [budgetsOpen, setBudgetsOpen] = useState(false);
  const [budgetDraft, setBudgetDraft] = useState<Record<ProviderCurrency, string>>({ RUB: '', USD: '', EUR: '' });
  const [budgetBusy, setBudgetBusy] = useState(false);
  const [exportBusy, setExportBusy] = useState(false);
  const [showAllCalendar, setShowAllCalendar] = useState(false);
  const [trendCurrency, setTrendCurrency] = useState<ProviderCurrency | null>(null);

  const totals = useMemo(() => {
    const result = new Map<ProviderCurrency, number>();
    for (const item of items) {
      if (item.amount === null) continue;
      result.set(item.currency, (result.get(item.currency) ?? 0) + item.amount);
    }
    return result;
  }, [items]);

  const groups = useMemo(() => {
    const result = new Map<string, { currency: ProviderCurrency; total: number }>();
    for (const item of items) {
      if (item.amount === null) continue;
      const group = [item.currency, item.country?.toUpperCase() || 'Без страны', cabinetHost(item.url)].join(' · ');
      result.set(group, { currency: item.currency, total: (result.get(group)?.total ?? 0) + item.amount });
    }
    return result;
  }, [items]);

  const idle = items.filter((item) => item.month_usage?.clients === 0);
  const fallbackSummary = [...totals].map(([currency, monthly]) => ({
    currency,
    monthly_total: monthly,
    annual_forecast: monthly * 12,
    budget: null,
    budget_percent: null,
    over_budget: false,
    item_count: 0,
  }));
  const summary = analytics ? analytics.currency_summary : fallbackSummary;

  const trendCurrencies = CURRENCIES.filter((currency) =>
    analytics?.monthly_trend.some((point) => (point.totals[currency] ?? 0) !== 0),
  );
  const activeTrendCurrency = trendCurrency && trendCurrencies.includes(trendCurrency) ? trendCurrency : trendCurrencies[0] ?? null;
  const calendar = [...(analytics?.calendar ?? [])].sort((a, b) => a.date.localeCompare(b.date) || a.days_left - b.days_left);
  const visibleCalendar = showAllCalendar ? calendar : calendar.slice(0, 6);

  const toggleBudgets = () => {
    if (!budgetsOpen) {
      setBudgetDraft({
        RUB: analytics?.budgets.RUB == null ? '' : String(analytics.budgets.RUB),
        USD: analytics?.budgets.USD == null ? '' : String(analytics.budgets.USD),
        EUR: analytics?.budgets.EUR == null ? '' : String(analytics.budgets.EUR),
      });
    }
    setBudgetsOpen((open) => !open);
  };

  const saveBudgets = async () => {
    if (!onSaveBudgets) return;
    setBudgetBusy(true);
    try {
      await onSaveBudgets({
        RUB: budgetDraft.RUB.trim() === '' ? null : budgetDraft.RUB.trim(),
        USD: budgetDraft.USD.trim() === '' ? null : budgetDraft.USD.trim(),
        EUR: budgetDraft.EUR.trim() === '' ? null : budgetDraft.EUR.trim(),
      });
      setBudgetsOpen(false);
      toast('Бюджеты сохранены', 'success');
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Не удалось сохранить бюджеты', 'error');
    } finally {
      setBudgetBusy(false);
    }
  };

  const exportCsv = async () => {
    if (!onExportCsv) return;
    setExportBusy(true);
    try {
      await onExportCsv();
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Не удалось скачать CSV', 'error');
    } finally {
      setExportBusy(false);
    }
  };

  return <section className="rounded-xl bg-card border border-line p-4 space-y-4 text-sm">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h3 className="font-semibold text-ink">Финансовая аналитика</h3>
        <p className="text-xs text-muted mt-1">По сохранённым месячным суммам, включая договоры с ежегодной оплатой. Валюты не суммируются между собой. Без суммы — {items.filter((item) => item.amount === null).length}.</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={toggleBudgets} aria-expanded={budgetsOpen}
          className="inline-flex items-center h-10 px-3 rounded-lg bg-paper border border-line text-sm text-ink btn-press">
          Бюджеты
        </button>
        <button type="button" onClick={() => void exportCsv()} disabled={!onExportCsv || exportBusy}
          className="inline-flex items-center gap-2 h-10 px-3 rounded-lg bg-paper border border-line text-sm text-ink btn-press disabled:opacity-50">
          {exportBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
          Скачать CSV
        </button>
      </div>
    </div>

    {budgetsOpen && (
      <div className="rounded-xl border border-line bg-paper p-3 space-y-3">
        <SettingsHistory scope="budgets" current={budgetDraft} onDraft={values => {
          setBudgetDraft({ RUB: String(values.RUB ?? ''), USD: String(values.USD ?? ''), EUR: String(values.EUR ?? '') });
        }} />
        <div className="grid sm:grid-cols-3 gap-3">
          {CURRENCIES.map((currency) => (
            <div key={currency}>
              <label htmlFor={`provider-budget-${currency}`} className="block text-xs text-muted mb-1">Бюджет {currency} в месяц</label>
              <input
                id={`provider-budget-${currency}`}
                value={budgetDraft[currency]}
                onChange={(event) => setBudgetDraft((draft) => ({ ...draft, [currency]: event.target.value }))}
                inputMode="decimal"
                placeholder="Без лимита"
                className="w-full bg-card border border-line rounded-lg px-3 py-2 text-sm text-ink font-mono"
              />
            </div>
          ))}
        </div>
        <div className="flex justify-end">
          <button type="button" onClick={() => void saveBudgets()} disabled={!onSaveBudgets || budgetBusy}
            className="inline-flex items-center gap-2 px-4 h-10 rounded-lg bg-brand text-on-accent text-sm font-medium btn-press disabled:opacity-50">
            {budgetBusy && <Loader2 className="w-4 h-4 animate-spin" />}
            Сохранить
          </button>
        </div>
      </div>
    )}

    <div className="space-y-3">
      {summary.length === 0 && <p className="text-xs text-faint">Суммы расходов ещё не заполнены.</p>}
      {summary.map((item) => {
        const percent = item.budget_percent;
        const over = item.over_budget || (percent !== null && percent > 100);
        const warn = !over && percent !== null && percent >= 85;
        const percentLabel = percent === null ? null : `${Math.round(percent)}%`;
        return (
          <div key={item.currency} className={`rounded-xl border border-line p-3 space-y-2 ${over ? 'bg-bad-soft' : warn ? 'bg-warn-soft' : 'bg-paper'}`}>
            <p className="font-mono text-ink">{money(item.monthly_total, item.currency)} в месяц · {money(item.annual_forecast, item.currency)} в год</p>
            {item.budget !== null && (
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className={over ? 'text-bad' : warn ? 'text-warn' : 'text-muted'}>
                    Бюджет {money(item.budget, item.currency)} · использовано {percentLabel ?? '—'}
                  </span>
                  {over && <span className="font-medium text-bad">Превышение бюджета</span>}
                  {warn && <span className="font-medium text-warn">Близко к лимиту</span>}
                </div>
                <div className="h-1.5 rounded-full bg-card overflow-hidden" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, Math.max(0, percent ?? 0))} aria-label={`Использование бюджета ${item.currency}`}>
                  <div className={`h-full rounded-full ${over ? 'bg-bad' : warn ? 'bg-warn' : 'bg-ok'}`} style={{ width: `${Math.min(100, Math.max(0, percent ?? 0))}%` }} />
                </div>
              </div>
            )}
          </div>
        );
      })}
    </div>

    {analytics && activeTrendCurrency && trendCurrencies.length > 0 && (
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-sm font-medium text-ink">Динамика расходов (12 мес.)</h4>
          <div className="flex gap-1.5" role="group" aria-label="Валюта графика">
            {trendCurrencies.map((currency) => (
              <button key={currency} type="button" onClick={() => setTrendCurrency(currency)}
                className={`px-2.5 h-8 rounded-lg border text-xs btn-press ${currency === activeTrendCurrency ? 'border-brand bg-brand-soft text-ink' : 'border-line bg-paper text-muted'}`}>
                {currency}
              </button>
            ))}
          </div>
        </div>
        <div className="rounded-xl border border-line bg-paper p-2">
          <TrendChart points={analytics.monthly_trend} currency={activeTrendCurrency} />
        </div>
      </div>
    )}

    {analytics && calendar.length > 0 && (
      <div className="space-y-2">
        <h4 className="text-sm font-medium text-ink">Календарь платежей (90 дней)</h4>
        <div className="divide-y divide-line rounded-xl border border-line bg-paper overflow-hidden">
          {visibleCalendar.map((event: ProviderCalendarEvent) => {
            const charge = event.charge_amount ?? event.amount;
            return (
              <div key={`${event.target_type}:${event.target_id}:${event.date}`} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
                <div className="min-w-0">
                  <p className="text-sm text-ink break-words">{event.name}</p>
                  <p className="text-xs text-muted">{calendarDate(event.date)} · {calendarDistance(event.days_left)}</p>
                </div>
                {charge !== null && (
                  <p className="font-mono text-sm text-ink">
                    {money(charge, event.currency)}
                    {event.is_annual && <span className="ml-1 text-xs text-muted">год</span>}
                  </p>
                )}
              </div>
            );
          })}
        </div>
        {calendar.length > 6 && (
          <button type="button" onClick={() => setShowAllCalendar((show) => !show)} className="text-xs text-info hover:text-ink btn-press">
            {showAllCalendar ? 'Показать ближайшие' : `Показать все (${calendar.length})`}
          </button>
        )}
      </div>
    )}

    {analytics && analytics.price_history.length > 0 && (
      <details>
        <summary className="cursor-pointer">История изменений цен</summary>
        <div className="mt-2 space-y-2">
          {analytics.price_history.map((entry) => (
            <p key={entry.id} className="text-xs break-words">
              <span className="text-muted">{historyDate(entry.recorded_at)}</span> · {entry.target_name} ·{' '}
              {entry.amount === null ? 'Снято' : money(entry.amount, entry.currency)}
            </p>
          ))}
        </div>
      </details>
    )}

    {groups.size > 0 && <details>
      <summary className="cursor-pointer">По странам и доменам кабинетов</summary>
      {[...groups].map(([label, { total, currency }]) => <p className="text-xs break-words mt-2" key={label}>{label} · {money(total, currency)} в месяц</p>)}
    </details>}
    {idle.length > 0 && <details>
      <summary className="cursor-pointer">Нет учтённого трафика в этом месяце ({idle.length})</summary>
      <p className="text-muted text-xs mt-2">{idle.map((item) => item.name).join(', ')}. Проверьте, поступают ли данные с нод.</p>
    </details>}
  </section>;
}

export function NodeCosts({ item }: { item: ProviderItem }) {
  const usage = item.month_usage;
  if (!usage || usage.bytes <= 0 || !usage.clients) return null;
  return <div className="text-xs text-muted space-y-1">
    <p>С начала месяца UTC или установки обновления · {formatBytes(usage.bytes)} · активных клиентов {usage.clients}</p>
    {item.amount !== null && <p>Месячная сумма на текущий объём · {money(item.amount / usage.clients, item.currency)} за клиента · {money(item.amount * 1e12 / usage.bytes, item.currency)} за ТБ</p>}
  </div>;
}
