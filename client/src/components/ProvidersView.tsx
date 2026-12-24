import { NodeCosts, ProviderCosts } from './ProviderCosts';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { BellRing, ChevronDown, ExternalLink, Eye, EyeOff, Loader2, RefreshCw, Save } from 'lucide-react';
import { countryFlag } from '../utils';
import { api } from '../api';
import type { ProviderAnalytics, ProviderCurrency, ProviderInput, ProviderItem, ProviderSettings, ProvidersData } from '../types';
import { useFeedback } from './ui/feedback-context';

const CURRENCIES: { id: ProviderCurrency; label: string }[] = [
  { id: 'RUB', label: '₽ RUB' },
  { id: 'USD', label: '$ USD' },
  { id: 'EUR', label: '€ EUR' },
];
const MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
const REMIND_OPTIONS = [0, 1, 2, 3, 5, 7, 14];
const TYPE_LABEL = { panel: 'Панель', node: 'Нода', bridge: 'Мост' } as const;

const inputClass = 'w-full bg-paper border border-line rounded-xl px-3 py-2 text-sm text-ink';

const keyOf = (item: ProviderItem) => `${item.target_type}:${item.target_id}`;

function toDraft(item: ProviderItem): ProviderInput {
  return {
    url: item.url ?? '',
    login: item.login ?? '',
    amount: item.amount === null ? '' : String(item.amount),
    currency: item.currency,
    pay_day: item.pay_day === null ? '' : String(item.pay_day),
    pay_month: item.pay_month === null ? '' : String(item.pay_month),
  };
}

/** «через 3 дня», «завтра», «сегодня» */
function dueLabel(item: Pick<ProviderItem, 'next_due' | 'days_left'>): string | null {
  if (item.next_due === null || item.days_left === null) return null;
  const [, m, d] = item.next_due.split('-').map(Number);
  const date = `${d} ${MONTHS[m - 1]}`;
  if (item.days_left === 0) return `сегодня, ${date}`;
  if (item.days_left === 1) return `завтра, ${date}`;
  return `${date} (через ${item.days_left} дн.)`;
}

function PaymentHorizon({ items }: { items: ProviderItem[] }) {
  const days = Array<number>(31).fill(0);
  for (const { days_left: day } of items) {
    if (day !== null && day >= 0 && day < days.length) days[day]++;
  }
  const peak = Math.max(...days, 1);
  return <svg className="payment-horizon text-brand" viewBox="0 0 620 150" preserveAspectRatio="none" aria-hidden="true">
    {Array.from({ length: 20 }, (_, band) => {
      const points = Array.from({ length: 156 }, (_, i) => {
        const day = i / 5 - band / 12;
        const weight = days.reduce((sum, count, k) => count ? sum + count * Math.exp(-((day - k) ** 2) / 4) : sum, 0);
        const y = 98 + band * 2.5 - Math.sin(day * .5 + band * .12) * 13
          - Math.sin(day * .23) * 11 - Math.min(1, weight / peak) * (70 - band * 2);
        return `${i * 4},${y.toFixed(1)}`;
      });
      return <polyline key={band} points={points.join(' ')} fill="none" stroke="currentColor" opacity={.85 - band * .032} />;
    })}
  </svg>;
}

const ProviderCard: React.FC<{ item: ProviderItem; onSaved: (items: ProviderItem[]) => void; hidden: boolean }> = ({ item, onSaved, hidden }) => {
  const { toast } = useFeedback();
  const [draft, setDraft] = useState<ProviderInput>(() => toDraft(item));
  const [password, setPassword] = useState<string | null>(null); // null — не менялся; только явная правка
  // Сохранённый пароль, полученный кнопкой «Показать»: просмотр не правка — карточка не «изменена», в PUT не уходит (#89)
  const [revealed, setRevealed] = useState<string | null>(null);
  const [shown, setShown] = useState(false);
  const [open, setOpen] = useState(false);
  const revealRequest = useRef(0);
  const conceal = useCallback(() => {
    revealRequest.current++;
    setShown(false);
    setRevealed(null);
  }, []);
  useEffect(() => {
    if (hidden) revealRequest.current++;
  }, [hidden]);
  if (hidden && (shown || revealed !== null)) {
    setShown(false);
    setRevealed(null);
  }
  const [busy, setBusy] = useState(false);
  const id = `${item.target_type}-${item.target_id}`;

  const dirty = JSON.stringify(draft) !== JSON.stringify(toDraft(item)) || password !== null;
  const set = (patch: Partial<ProviderInput>) => setDraft((d) => ({ ...d, ...patch }));
  const due = dueLabel(item);
  const soon = item.days_left !== null && item.days_left <= 3;

  const toggleShow = async () => {
    if (shown) { conceal(); return; }
    if (password === null && revealed === null && item.password_saved) {
      const request = ++revealRequest.current;
      try {
        const value = await api.getProviderPassword(item.target_type, item.target_id);
        if (request !== revealRequest.current) return;
        setRevealed(value);
      }
      catch (err) { toast(err instanceof Error ? err.message : 'Не удалось получить пароль', 'error'); return; }
    }
    setShown(true);
  };

  const save = async () => {
    setBusy(true);
    try {
      const items = await api.saveProvider(item.target_type, item.target_id, { ...draft, ...(password !== null ? { password } : {}) });
      onSaved(items);
      setPassword(null);
      conceal();
      toast('Данные провайдера сохранены', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Не удалось сохранить', 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <article hidden={hidden} aria-label={item.name} className="border-t border-line first:border-0">
      <button className="provider-row text-left text-sm hover:bg-soft aria-expanded:bg-soft"
        aria-expanded={open} aria-controls={`${id}-form`} onClick={() => {
          setOpen(!open);
          if (open) conceal();
        }}>
        <span className="min-w-0">
          <strong className="block truncate">{item.country && countryFlag(item.country)} {item.name}</strong>
          <span className="text-xs text-muted block truncate">{TYPE_LABEL[item.target_type]}{item.host && ` · ${item.host}`}</span>
        </span>
        <span className="font-mono text-xs sm:text-sm">
          {item.amount == null ? '—' : `${item.amount.toLocaleString('ru-RU')} ${item.currency}`}
        </span>
        <span className={soon ? 'text-warn' : 'text-muted'}>{due ? `Платёж: ${due}` : 'Дата не задана'}</span>
        <span className="text-xs text-muted">{dirty ? 'Есть изменения' : item.url ? 'Кабинет указан' : 'Не указан'}</span>
        <ChevronDown className={`size-4 text-brand ${open ? 'rotate-180' : ''}`} />
      </button>
      <div hidden={!open} id={`${id}-form`} className="space-y-4 p-4 sm:p-5">
      <NodeCosts item={item} />

      <div className="grid md:grid-cols-2 gap-4">
        <div>
          <label htmlFor={`${id}-url`} className="block text-xs text-muted mb-1">Личный кабинет</label>
          <div className="flex gap-2">
            <input id={`${id}-url`} value={draft.url} onChange={(e) => set({ url: e.target.value })} placeholder="https://…" inputMode="url" autoComplete="off" className={`${inputClass} font-mono`} />
            {item.url && (
              <a href={item.url} target="_blank" rel="noopener noreferrer" title="Открыть кабинет" aria-label="Открыть кабинет"
                className="shrink-0 inline-flex items-center justify-center w-10 h-10 rounded-lg bg-paper border border-line text-muted hover:text-ink btn-press">
                <ExternalLink className="w-4 h-4" />
              </a>
            )}
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label htmlFor={`${id}-login`} className="block text-xs text-muted mb-1">Логин</label>
            <input id={`${id}-login`} value={draft.login} onChange={(e) => set({ login: e.target.value })} autoComplete="off" className={`${inputClass} font-mono`} />
          </div>
          <div>
            <label htmlFor={`${id}-password`} className="block text-xs text-muted mb-1">Пароль</label>
            <div className="flex gap-2">
              <input
                id={`${id}-password`}
                type={shown ? 'text' : 'password'}
                autoComplete="new-password"
                value={password ?? revealed ?? ''}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={item.password_saved ? '••••••••' : ''}
                className={`${inputClass} font-mono min-w-0`}
              />
              {(item.password_saved || password) && (
                <button type="button" onClick={() => void toggleShow()} title={shown ? 'Скрыть пароль' : 'Показать пароль'} aria-label={shown ? 'Скрыть пароль' : 'Показать пароль'}
                  className="shrink-0 inline-flex items-center justify-center w-10 h-10 rounded-lg bg-paper border border-line text-muted hover:text-ink btn-press">
                  {shown ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <div>
          <label htmlFor={`${id}-amount`} className="block text-xs text-muted mb-1">Сумма в месяц</label>
          <input id={`${id}-amount`} value={draft.amount} onChange={(e) => set({ amount: e.target.value })} inputMode="decimal" placeholder="500" className={`${inputClass} font-mono`} />
        </div>
        <div>
          <label htmlFor={`${id}-currency`} className="block text-xs text-muted mb-1">Валюта</label>
          <select id={`${id}-currency`} value={draft.currency} onChange={(e) => set({ currency: e.target.value as ProviderCurrency })} className={inputClass}>
            {CURRENCIES.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor={`${id}-day`} className="block text-xs text-muted mb-1">Дата платежа: день</label>
          <input id={`${id}-day`} value={draft.pay_day} onChange={(e) => set({ pay_day: e.target.value.replace(/\D/g, '').slice(0, 2) })} inputMode="numeric" placeholder="15" className={`${inputClass} font-mono`} />
        </div>
        <div>
          <label htmlFor={`${id}-month`} className="block text-xs text-muted mb-1">месяц</label>
          <select id={`${id}-month`} value={draft.pay_month} onChange={(e) => set({ pay_month: e.target.value })} className={inputClass}>
            <option value="">каждый месяц</option>
            {MONTHS.map((m, i) => <option key={m} value={i + 1}>{m} (раз в год)</option>)}
          </select>
        </div>
      </div>

      <div className="flex justify-end">
        <button type="button" disabled={!dirty || busy} onClick={() => void save()}
          className="inline-flex items-center gap-2 px-4 h-10 rounded-lg bg-brand text-on-accent text-sm font-medium btn-press disabled:opacity-50">
          {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
          Сохранить
        </button>
      </div>
      </div>
    </article>
  );
};

type RemindersCardProps = {
  settings: ProviderSettings;
  telegramReady: boolean;
  onSaved: (s: ProviderSettings) => void;
  now?: Date;
  timeZone?: string;
};

export const RemindersCard: React.FC<RemindersCardProps> = ({ settings, telegramReady, onSaved, now, timeZone }) => {
  const { toast } = useFeedback();
  const [form, setForm] = useState(settings);
  const [busy, setBusy] = useState(false);
  const [openedAt] = useState(() => new Date());
  const options = [...new Set([...REMIND_OPTIONS, ...settings.remind_days])].sort((a, b) => a - b);
  const dirty = JSON.stringify(form) !== JSON.stringify(settings);
  const effectiveNow = now ?? openedAt;
  const localHourFormatter = new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone,
  });
  const localHour = (utcHour: number) => localHourFormatter.format(
    new Date(Date.UTC(effectiveNow.getUTCFullYear(), effectiveNow.getUTCMonth(), effectiveNow.getUTCDate(), utcHour)),
  );

  const toggleDay = (day: number) => setForm((f) => ({
    ...f,
    remind_days: f.remind_days.includes(day) ? f.remind_days.filter((d) => d !== day) : [...f.remind_days, day].sort((a, b) => b - a),
  }));

  const save = async () => {
    setBusy(true);
    try {
      const saved = await api.saveProviderSettings(form);
      setForm(saved);
      onSaved(saved);
      toast('Напоминания сохранены', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Не удалось сохранить', 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="bg-card border border-line rounded-2xl p-4 sm:p-5 space-y-4">
      <div className="flex items-center gap-2">
        <BellRing className="w-5 h-5 text-info" />
        <h3 className="text-base font-semibold text-ink">Напоминания об оплате в Telegram</h3>
      </div>
      {!telegramReady && (
        <div className="p-3 rounded-xl border border-line bg-warn-soft text-warn text-xs">
          Telegram не настроен или выключен, напоминания не уйдут. Бот и ID чата задаются в разделе «Безопасность», карточка «Уведомления в Telegram».
        </div>
      )}
      <label className="flex items-center gap-3 text-sm text-ink cursor-pointer">
        <input type="checkbox" checked={form.remind_enabled} onChange={(e) => setForm({ ...form, remind_enabled: e.target.checked })} />
        Напоминать о платежах
      </label>
      <fieldset className="space-y-2">
        <legend className="text-xs text-muted">Когда напоминать</legend>
        <div className="flex flex-wrap gap-2">
          {options.map((day) => (
            <label key={day} className={`px-3 h-10 inline-flex items-center gap-2 rounded-lg border text-sm cursor-pointer focus-within:outline-2 focus-within:outline-brand btn-press ${form.remind_days.includes(day) ? 'border-brand bg-brand-soft text-ink' : 'border-line bg-paper text-muted'}`}>
              <input type="checkbox" className="sr-only" checked={form.remind_days.includes(day)} onChange={() => toggleDay(day)} />
              {day === 0 ? 'В день платежа' : day === 1 ? 'За 1 день' : `За ${day} дн.`}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="max-w-xs">
        <label htmlFor="providers-hour" className="block text-xs text-muted mb-1">Во сколько присылать</label>
        <select id="providers-hour" value={form.remind_hour} onChange={(e) => setForm({ ...form, remind_hour: Number(e.target.value) })} className={inputClass}>
          {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{String(h).padStart(2, '0')}:00 UTC (у вас {localHour(h)})</option>)}
        </select>
      </div>
      <div className="flex justify-end">
        <button type="button" disabled={!dirty || busy || form.remind_days.length === 0} onClick={() => void save()}
          className="inline-flex items-center gap-2 px-4 h-10 rounded-lg bg-brand text-on-accent text-sm font-medium btn-press disabled:opacity-50">
          {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
          Сохранить
        </button>
      </div>
    </section>
  );
};

export const ProvidersView: React.FC = () => {
  const [filter, setFilter] = useState('all');
  const [data, setData] = useState<ProvidersData | null>(null);
  const [analytics, setAnalytics] = useState<ProviderAnalytics | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadAnalytics = useCallback(async () => {
    if (typeof api.getProviderAnalytics !== 'function') return;
    try {
      setAnalytics(await api.getProviderAnalytics());
    } catch {
      setAnalytics(null);
    }
  }, []);

  const load = useCallback(async () => {
    void loadAnalytics();
    try {
      setData(await api.getProviders());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка загрузки провайдеров');
    }
  }, [loadAnalytics]);

  const saveBudgets = useCallback(async (budgets: Partial<Record<ProviderCurrency, number | string | null>>) => {
    const result = await api.saveProviderBudgets(budgets);
    setAnalytics(result.analytics);
  }, []);

  const exportCsv = useCallback(async () => {
    await api.downloadProvidersCsv();
  }, []);

  const nextPayment = data?.items.filter(item => item.days_left != null && item.next_due)
    .sort((a, b) => a.days_left! - b.days_left!)[0];
  const filters = [
    { id: 'all', title: 'Все объекты', match: () => true },
    { id: 'week', title: 'В течение недели', match: (item: ProviderItem) => item.days_left != null && item.days_left < 7 },
    { id: 'annual', title: 'Ежегодно', match: (item: ProviderItem) => item.pay_month != null },
    { id: 'missing', title: 'Без даты', match: (item: ProviderItem) => !item.next_due },
  ];
  const matches = filters.find(f => f.id === filter)!.match;

  const providerSaved = useCallback((items: ProviderItem[]) => {
    setData((current) => current ? { ...current, items } : current);
    void loadAnalytics();
  }, [loadAnalytics]);

  useEffect(() => { void Promise.resolve().then(load); }, [load]);

  return (
    <div className="space-y-6">
      <div className="relative isolate overflow-hidden border-b border-line pt-2 pb-6">
        {data && <PaymentHorizon items={data.items} />}
        <div className="flex items-center justify-between">
          <h1 className="text-2xl sm:text-4xl font-semibold tracking-tight">Провайдеры</h1>
          <button type="button" onClick={() => void load()} className="p-3 rounded-lg bg-paper border border-line text-muted hover:text-ink" title="Обновить" aria-label="Обновить"><RefreshCw className="w-4 h-4" /></button>
        </div>
        <p className="text-muted text-sm mt-1">Кабинеты и платежи за панель, ноды и мосты</p>
        <div className="flex text-xs mt-5">
          {filters.map(f => <button key={f.id} aria-pressed={filter === f.id} onClick={() => setFilter(f.id)}
            className="text-left flex flex-col border-l border-line first:border-0 px-2 sm:px-6 first:pl-0 text-muted hover:text-brand aria-pressed:text-brand">
            <strong className="text-xl sm:text-3xl font-semibold mb-1">{data ? String(data.items.filter(f.match).length).padStart(2, '0') : '—'}</strong>
            {f.title}
          </button>)}
        </div>
      </div>

      {error && <div className="p-3 rounded-xl border border-line bg-bad-soft text-bad text-sm">{error}</div>}
      {!data && !error && <div className="text-sm text-faint py-12 text-center">Загрузка...</div>}

      {data && (
        <>
          <div>
            <h2 className="text-lg sm:text-xl font-semibold mb-4">Платёжные данные</h2>
            <div className="border border-line bg-card rounded-xl overflow-hidden">
              <div className="provider-row provider-labels text-xs text-muted uppercase tracking-wider">
                <span>Объект</span><span>В месяц</span><span>Следующий платёж</span><span>Кабинет</span>
              </div>
              {data.items.map(item =>
                <ProviderCard key={`${keyOf(item)}:${item.url}:${item.login}:${item.amount}:${item.currency}:${item.pay_day}:${item.pay_month}:${item.password_saved}`}
                  hidden={!matches(item)} item={item} onSaved={providerSaved} />)}
              {!data.items.some(matches) && <p className="p-5 text-muted text-sm">Нет объектов по этому фильтру. <button className="text-brand" onClick={() => setFilter('all')}>Показать все</button></p>}
            </div>
          </div>
          {nextPayment && !(analytics && analytics.calendar.length > 0) && <p className="text-sm text-muted wrap-anywhere">
            Ближайший платёж <strong className="text-ink">{nextPayment.name}</strong>, {dueLabel(nextPayment)}
          </p>}
          <ProviderCosts items={data.items} analytics={analytics} onSaveBudgets={saveBudgets} onExportCsv={exportCsv} />
          <details className="border-y border-line py-2">
            <summary className="text-sm py-2 font-medium">
              Напоминания о платежах
              <span className="ml-2 text-muted">{!data.telegram_ready ? 'Telegram не настроен' : data.settings.remind_enabled ? 'Включены' : 'Выключены'}</span>
            </summary>
            <RemindersCard settings={data.settings} telegramReady={data.telegram_ready} onSaved={(settings) => setData({ ...data, settings })} />
          </details>
        </>
      )}
    </div>
  );
};
