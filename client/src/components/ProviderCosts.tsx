import type { ProviderItem } from '../types';
import { formatBytes } from '../utils';

const money = (value: number, currency: string) =>
  value.toLocaleString('ru-RU', { style: 'currency', currency, maximumFractionDigits: 2 });

export function ProviderCosts({ items }: { items: ProviderItem[] }) {
  const totals = new Map<string, number>();
  const groups = new Map<string, { currency: string; total: number }>();
  const idle = items.filter(i => i.month_usage?.clients === 0);
  for (const item of items) {
    if (item.amount === null) continue;
    const { currency, amount } = item;
    totals.set(currency, (totals.get(currency) ?? 0) + amount);
    const provider = item.url ? new URL(item.url).hostname : 'Без кабинета';
    const group = [currency, item.country?.toUpperCase() || 'Без страны', provider].join(' · ');
    groups.set(group, { currency, total: (groups.get(group)?.total ?? 0) + amount });
  }
  return <section className="rounded-xl bg-card border border-line p-4 space-y-3 text-sm">
    <h3 className="font-semibold">Прогноз расходов</h3>
    <p className="text-xs text-muted">По сохранённым месячным суммам, включая договоры с ежегодной оплатой. Без суммы — {items.filter(i => i.amount === null).length}.</p>
    {[...totals].map(([currency, value]) => <p key={currency} className="font-mono">{money(value, currency)} в месяц · {money(value * 12, currency)} в год</p>)}
    {groups.size > 0 && <details>
      <summary className="cursor-pointer">По странам и доменам кабинетов</summary>
      {[...groups].map(([label, { total, currency }]) => <p className="text-xs break-words mt-2" key={label}>{label} · {money(total, currency)} в месяц</p>)}
    </details>}
    {idle.length > 0 && <details>
      <summary className="cursor-pointer">Нет учтённого трафика в этом месяце ({idle.length})</summary>
      <p className="text-muted text-xs mt-2">{idle.map(i => i.name).join(', ')}. Проверьте, поступают ли данные с нод.</p>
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
