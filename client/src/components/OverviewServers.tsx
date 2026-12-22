import { useState } from 'react';
import { freshMetrics, serverIndicator, SERVER_INDICATOR_LABEL } from '../serverHealth';
import type { Server } from '../types';
import { StatusBadge } from './ui/Controls';

const resources = [
  { key: 'cpu_percent', label: 'ЦП', color: 'bg-brand' },
  { key: 'ram_percent', label: 'ОЗУ', color: 'bg-violet' },
  { key: 'disk_percent', label: 'Диск', color: 'bg-warn' },
] as const;
const order = { bad: 0, warn: 1, installing: 2, idle: 3, ok: 4 };

export function OverviewServers({ servers, now }: { servers: Server[]; now: number }) {
  const [sort, setSort] = useState<'state' | typeof resources[number]['key']>('state');
  const rows = servers.map(server => ({
    server, state: serverIndicator(server), metrics: freshMetrics(server, now),
  }));
  rows.sort((a, b) => {
    if (sort === 'state') return order[a.state] - order[b.state];
    return (b.metrics?.[sort] ?? -1) - (a.metrics?.[sort] ?? -1);
  });
  return <section className="@container bg-card border border-line rounded-2xl p-4 sm:p-5 min-w-0">
    <div className="flex flex-wrap gap-2 justify-between items-center mb-3">
      <h2 className="font-semibold text-lg">Серверы</h2>
      <a href="#/servers" className="text-sm font-medium text-brand">Все серверы ({servers.length})</a>
    </div>
    <div className="flex gap-1 flex-wrap items-center text-xs mb-1">
      <span className="text-muted mr-1">Сортировка</span>
      {[{ key: 'state', label: 'Сбои' } as const, ...resources].map(({ key, label }) =>
        <button key={key} aria-pressed={key === sort} onClick={() => setSort(key)}
          className="rounded-lg min-h-10 sm:min-h-8 px-2.5 hover:bg-soft aria-pressed:bg-brand-soft aria-pressed:text-brand">
          {label}
        </button>)}
    </div>
    {rows.slice(0, 6).map(({ server, state, metrics }) =>
      <a key={server.id} href={`#/servers/${server.id}`}
        className="grid gap-2 @min-[34rem]:grid-cols-2 items-center py-3 text-sm border-b border-line last:border-0 hover:text-info">
        <span className="flex items-center justify-between gap-2 min-w-0">
          <span className="truncate font-medium">{server.name}
            <span className="block text-xs text-muted truncate">
              {server.remote_panel_id != null ? 'Партнёр' : server.agent_managed ? 'Агент' : server.has_ssh_key || server.has_ssh_password ? 'SSH' : null}
              <span className="ml-2 font-mono">{server.host}</span>
            </span>
          </span>
          <StatusBadge className="max-w-1/2 shrink-0" tone={state === 'bad' || state === 'ok' || state === 'warn' ? state : 'neutral'}>
            {SERVER_INDICATOR_LABEL[state]}
          </StatusBadge>
        </span>
        <span className="grid grid-cols-3 gap-3 @min-[34rem]:pl-3">
          {resources.map(({ key, label, color }) => {
            const value = metrics?.[key];
            return <span key={key} className="text-xs">
              <span className="flex justify-between gap-1 flex-wrap">
                <span className="text-muted">{label}</span>
                <span className="font-mono">{value == null ? '—' : `${Math.round(value)}%`}</span>
              </span>
              <span className="mt-1 block rounded-full bg-line h-1 overflow-hidden">
                {value != null && <span className={`block h-full ${color}`} style={{ width: `${value}%` }} />}
              </span>
            </span>;
          })}
        </span>
      </a>)}
    {rows.some(r => !r.metrics) && <p className="text-xs text-muted mt-2">Прочерк означает, что свежего замера нет.</p>}
  </section>;
}
