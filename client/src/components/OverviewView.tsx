import { useMetricTime } from '../hooks/useMetricTime';
import { useState } from 'react';
import { RefreshCw, Activity, CircleAlert, ArrowDown, ArrowUp, ArrowUpRight, GripVertical, SlidersHorizontal } from 'lucide-react';
import { api } from '../api';
import { useFavorites, usePreference } from '../hooks/usePreference';
import { usePeriodicRead } from '../hooks/usePeriodicRead';
import { serverIndicator, serverReachable, freshMetrics, SERVER_INDICATOR_DOT, SERVER_INDICATOR_LABEL } from '../serverHealth';
import type { CatalogPluginItem, Overview, Server } from '../types';
import { formatBytes, parseServerDate } from '../utils';
import { eventLink } from '../overview';
import { MetricCurve } from './ui/MetricCurve';
import { FleetLoad } from './FleetLoad';
import { getPluginIcon } from '../plugins/menu';
import { Field, StatusBadge } from './ui/Controls';
import { PluginWidgetsRow } from './ServersView';

type Props = { onBackups?: () => void; owner: string; servers: Server[]; onAddServer: () => void; plugins: CatalogPluginItem[]; servicesOnly: boolean };
const headings = {
  attention: 'Состояние инфраструктуры', events: 'Последние события', widgets: 'Виджеты плагинов',
  favorites: 'Избранные серверы', payments: 'Ближайшие платежи', backups: 'Резервные копии', traffic: 'Трафик VPN',
};
type Block = keyof typeof headings;
const order: Block[] = ['traffic', 'attention', 'events', 'widgets', 'favorites', 'payments', 'backups'];
const defaults = order.map(id => ({
  id, wide: id === 'widgets' || id === 'backups', hidden: ['favorites', 'payments', 'backups'].includes(id),
}));
const date = (value: string | null) => value ? parseServerDate(value).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' }) : 'Нет данных';
const row = 'flex items-center justify-between py-2.5 gap-3 text-sm border-b border-line last:border-0 hover:text-info min-w-0';
const muted = 'text-xs text-muted leading-relaxed';
const readRecent = () => api.getEvents({ limit: 6 });

function trafficSeries(data: Overview, days: number) {
  const step = days === 1 ? 1 : 24;
  const last = Math.floor(data.hour / step);
  const first = last - (days === 1 ? 24 : days) + 1;
  const bins = Array.from({ length: last - first + 1 }, (_, i) => {
    const hour = (first + i) * step;
    return { hour, rx: 0, tx: 0, tracked: (hour + step) * 3600 > data.since };
  });
  for (const p of data.traffic) {
    const bin = bins[Math.floor(p.hour / step) - first];
    if (bin) { bin.rx += p.rx; bin.tx += p.tx; }
  }
  return bins;
}

function Traffic({ data }: { data: Overview }) {
  const [days, setDays] = useState(1);
  const [focus, setFocus] = useState<number>();
  const bins = trafficSeries(data, days);
  const peak = Math.max(1, ...bins.map(b => Math.max(b.rx, b.tx)));
  const series = (field: 'rx' | 'tx') => bins.map((b, i) => b.tracked ? {
    x: (i + .5) * 720 / bins.length, y: 180 - b[field] * 176 / peak,
  } : null);
  const selected = bins.find(b => b.hour === focus);
  const sample = selected ?? bins.reduce((s, b) => ({ rx: s.rx + b.rx, tx: s.tx + b.tx }), { rx: 0, tx: 0 });
  const label = (hour: number) => new Date(hour * 3600000).toLocaleString('ru-RU',
    days === 1 ? { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' } : { day: '2-digit', month: 'short', timeZone: 'UTC' });
  return <div>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex items-baseline flex-wrap gap-3"><strong className="font-mono text-2xl tracking-tight">
        {selected && !selected.tracked ? 'Нет замеров' : formatBytes(sample.rx + sample.tx)}</strong>
        <span className={muted}>{selected ? `${label(selected.hour)} UTC` : 'За период'}</span>
      </div>
      <div className="flex gap-1 bg-paper p-1 rounded-lg border border-line">
        {[1, 7, 30].map(d => <button key={d} aria-pressed={d === days}
          className="min-h-10 px-3 rounded-md text-xs text-muted aria-pressed:text-brand aria-pressed:bg-brand-soft"
          onClick={() => { setDays(d); setFocus(undefined); }}>{d === 1 ? '24 ч' : `${d} дн.`}</button>)}
      </div>
    </div>
    <div className={`flex flex-wrap gap-4 text-xs font-mono mt-2 ${selected && !selected.tracked ? 'invisible' : ''}`}>
      <span className="text-brand">↓ Получено {formatBytes(sample.tx)}</span>
      <span className="text-violet">↑ Отдано {formatBytes(sample.rx)}</span>
    </div>
    <div className="relative h-44 mt-5 flex" onMouseLeave={() => setFocus(undefined)}>
      <svg viewBox="0 0 720 184" className="absolute inset-0 w-full h-full pointer-events-none" preserveAspectRatio="none" aria-hidden="true">
        {[4, 48, 92, 136, 180].map(y => <path key={y} d={`M0 ${y}h720`} stroke="var(--color-line)" strokeDasharray="4 5" />)}
        <MetricCurve points={series('tx')} color="var(--color-brand)" baseline={180} />
        <MetricCurve points={series('rx')} color="var(--color-violet)" baseline={180} />
      </svg>
      {bins.map(b => <button key={b.hour} className="relative flex-1 min-w-0 hover:bg-brand-soft focus-visible:outline-brand"
        onMouseEnter={() => setFocus(b.hour)} onFocus={() => setFocus(b.hour)} onBlur={() => setFocus(undefined)}
        onClick={e => { e.currentTarget.focus(); setFocus(b.hour); }}
        aria-label={`${label(b.hour)} UTC: ${b.tracked ? formatBytes(b.rx + b.tx) : 'нет замеров'}`}>
        {focus === b.hour && <span className="absolute inset-y-0 left-1/2 w-px bg-muted" />}
      </button>)}
    </div>
    <div className="flex justify-between text-xs text-muted font-mono mt-2">
      <span>{label(bins[0].hour)}</span><span>{label(bins[Math.floor(bins.length / 2)].hour)} UTC</span><span>{label(bins[bins.length - 1].hour)}</span>
    </div>
    <p className={`${muted} mt-3`}>Учёт с {date(new Date(data.since * 1000).toISOString())}. При отсутствии трафика или свежего опроса прироста не будет.</p>
  </div>;
}

function Services({ data, servers, plugins }: Pick<Props, 'servers' | 'plugins'> & { data: Overview }) {
  const [query, setQuery] = useState('');
  const pluginById = new Map(plugins.map(p => [p.id, p]));
  const hosts = new Map(servers.map(s => [s.id, s]));
  const labels: Record<string, string> = { running: 'Работает', error: 'Ошибка', stopped: 'Остановлен', missing: 'Не найден', installed: 'Установлен' };
  const rows = data.services.map(item => {
    const plugin = pluginById.get(item.plugin_id);
    // Сервис, объявленный runtime-плагином, может быть не привязан к серверу (server_id = null): ссылка на «№null» уводила бы не туда
    const serverName = item.server_id === null ? null : hosts.get(item.server_id)?.name;
    return { id: item.server_id, name: plugin?.name ?? item.plugin_id, version: plugin?.installed_version,
      where: serverName ?? (item.server_id === null ? 'Панель' : `№${item.server_id}`),
      status: labels[item.status] ?? 'Неизвестно', time: date(item.updated_at),
      href: item.server_id === null ? '#/plugins' : `#/servers/${item.server_id}` };
  });
  for (const server of servers) {
    for (const name of server.plugin_badges ?? []) {
      const plugin = plugins.find(p => p.name === name);
      rows.push({ id: server.id, name, version: plugin?.installed_version, status: 'Отмечен плагином', time: '—', where: server.name,
        href: plugin?.has_client_bundle ? `#/plugins/${plugin.id}` : `#/servers/${server.id}` });
    }
  }
  const visible = rows.filter(s => [s.name, s.where, s.status].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  return <div className="space-y-4">
    <div className="flex flex-wrap gap-3 items-center">
      <Field type="search" aria-label="Поиск сервисов" placeholder="Сервис, сервер или состояние" value={query} onChange={e => setQuery(e.target.value)}
        className="flex-1 min-w-0 w-full max-w-lg rounded-lg border border-line bg-paper px-3 py-2.5 text-sm" />
      <a href="#/plugins" className="rounded-lg btn-press bg-brand text-on-accent px-4 py-2.5 text-sm">Каталог плагинов</a>
    </div>
    <p className={muted}>Показано: {visible.length}. Версия относится к плагину панели. Отметка runtime-плагина не подтверждает работу контейнера.</p>
    <div className="bg-card border border-line rounded-xl px-4">
      {visible.map((s, i) => <a key={`${s.id}:${s.name}:${i}`} href={s.href} className={`${row} grid grid-cols-1 md:grid-cols-[2fr_2fr_2fr_1fr_2fr_auto]`}>
        <strong className="truncate">{s.name}</strong><span className="truncate">{s.where}</span>
        <span className={s.status === 'Работает' ? 'text-ok' : s.status === 'Ошибка' ? 'text-bad' : 'text-muted'}>{s.status}</span>
        <span className="text-xs font-mono">{s.version ?? '—'}</span><span className={muted}>{s.time}</span><ArrowUpRight className="hidden md:block" size={15} />
      </a>)}
      {!visible.length && <p className="py-6 text-muted text-sm">{rows.length ? 'Ничего не найдено.' : 'Нет зарегистрированных экземпляров. Откройте сервер, чтобы настроить сервис.'}</p>}
    </div>
  </div>;
}

function RecentEvents() {
  const { data, error } = usePeriodicRead(readRecent);
  return <>{error && <p className="text-bad text-xs">{error}</p>}
    {data?.items.map(e => <a href={eventLink(e)} className={row} key={e.id}>
      <span className={`grid size-9 place-items-center rounded-full shrink-0 ${e.level === 'error' ? 'bg-bad-soft text-bad' : e.level === 'warning' ? 'bg-warn-soft text-warn' : 'bg-brand-soft text-brand'}`}>
        {e.level === 'info' ? <Activity size={17} /> : <CircleAlert size={17} />}
      </span>
      <span className="flex-1 min-w-0 flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
        <span className="line-clamp-2 wrap-anywhere">{e.message}</span>
        <time className={`${muted} shrink-0`}>{date(e.created_at)}</time>
      </span>
    </a>)}
    {!data?.items.length && !error && <p className={muted}>{data ? 'Пока нет событий' : 'Загрузка…'}</p>}
  </>;
}

export default function OverviewView({ onBackups, owner, servers, plugins, onAddServer, servicesOnly }: Props) {
  const { data, error, reload } = usePeriodicRead(api.getOverview);
  const [favorites] = useFavorites(owner);
  const now = useMetricTime();
  const [edit, setEdit] = useState(false);
  const [saved, setLayout] = usePreference<typeof defaults | null>(`dementia.dashboard.${owner}`, null, blocks =>
    Array.isArray(blocks) && blocks.length === defaults.length && new Set(blocks.map(b => b.id)).size === defaults.length &&
    blocks.every(b => Object.hasOwn(headings, b.id) && typeof b.wide === 'boolean' && typeof b.hidden === 'boolean'));
  const hasVpn = plugins.some(plugin => ['amneziawg', 'vless-reality'].includes(plugin.id));
  const layout = saved ?? defaults.map(b => b.id === 'traffic' ? { ...b, hidden: !hasVpn } : b);
  const visible = layout.filter(b => !b.hidden);
  const showGraph = servers.length > 0 && visible[0]?.id === 'traffic' && !visible[0].wide;
  const move = (from: number, to: number) => {
    if (!layout[from] || !layout[to]) return;
    const next = [...layout];
    next.splice(to, 0, ...next.splice(from, 1));
    setLayout(next);
  };
  const loadError = error && <div role="alert" className="text-sm text-bad">{error} <button className="underline" onClick={reload}>Повторить</button></div>;
  if (servicesOnly) return <>{loadError}{data ? <Services data={data} servers={servers} plugins={plugins} /> : !error && 'Загрузка сервисов…'}</>;
  const attention = servers.filter(s => ['warn', 'bad'].includes(serverIndicator(s)) || s.needs_sync || s.needs_apply)
    .sort((a, b) => Number(serverIndicator(b) === 'bad') - Number(serverIndicator(a) === 'bad'));
  const offlineCount = attention.filter(s => serverIndicator(s) === 'bad').length;
  const updates = plugins.filter(p => p.update_available).length;
  const backup = data?.backups;
  const online = servers.filter(serverReachable).length;
  const monitors = data?.monitors;
  const monitorIssue = monitors && monitors.up < monitors.total;
  const backupIssue = backup?.failed || backup?.verificationFailed;
  const issues = [
    ...attention.map(server => {
      const indicator = serverIndicator(server);
      const disk = server.metrics?.disk_percent;
      const reason = indicator === 'warn' && disk != null ? `Диск заполнен на ${Math.round(disk)}%`
        : indicator === 'bad' || indicator === 'warn' ? SERVER_INDICATOR_LABEL[indicator] : 'Ждёт применения изменений';
      return { title: server.name, reason, href: `#/servers/${server.id}`, action: 'Открыть сервер' };
    }),
    ...(monitorIssue ? [{ title: 'Мониторинг', reason: `В норме ${monitors.up} из ${monitors.total}`, href: '#/uptime', action: 'К проверкам' }] : []),
    ...(backupIssue ? [{ title: 'Резервные копии', reason: backup?.failed ? 'Ошибка копирования' : 'Ошибка проверки', href: '#/security', action: 'К настройкам' }] : []),
    ...(updates ? [{ title: 'Обновления плагинов', reason: String(updates), href: '#/plugins', action: 'Открыть каталог' }] : []),
  ];
  const [lead, ...rest] = issues;
  const form = new Intl.PluralRules('ru').select(servers.length);
  const noun = form === 'one' ? 'сервер' : form === 'few' ? 'сервера' : 'серверов';
  const title = online === servers.length
    ? servers.length === 1 ? 'Сервер в сети' : `Все ${online} ${noun} в сети`
    : `Серверы в сети: ${online} из ${servers.length}`;
  const renderBlock = (id: Block) => {
    if (id === 'widgets') return plugins.length ? <PluginWidgetsRow /> : null;
    if (id === 'events') return <RecentEvents />;
    if (id === 'attention') {
      const pending = servers.length - online;
      const actionClass = 'inline-flex items-center gap-2 min-h-10 bg-brand text-on-accent rounded-lg btn-press font-semibold text-sm px-4';
      return <>
        <div>
          <h2 className="mb-2 text-lg font-semibold wrap-anywhere">
            {lead ? lead.title : !servers.length ? 'Подключите первый сервер'
              : pending ? `Ожидают проверки или установки: ${pending}` : 'Все серверы доступны'}
          </h2>
          {lead && <p className="mb-4 text-sm text-muted">{lead.reason}</p>}
          {!servers.length && !lead && <p className="mb-4 text-sm text-muted">Подготовьте адрес Linux-сервера, имя пользователя SSH и пароль или приватный ключ.</p>}
          {lead || servers.length ? <a onClick={lead?.href === '#/security' ? onBackups : undefined} href={lead?.href ?? '#/servers'} className={actionClass}>
            {lead?.action ?? 'К серверам'} <ArrowUpRight size={16} />
          </a> : <button onClick={onAddServer} className={actionClass}>Добавить сервер</button>}
        </div>
        {rest.length > 0 && <details className="mt-3 text-sm text-muted">
          <summary className="cursor-pointer py-2">Ещё требуют внимания: {rest.length}</summary>
          {rest.map(issue => <a onClick={issue.href === '#/security' ? onBackups : undefined} key={issue.href} className={row} href={issue.href}>
            <span className="truncate">{issue.title}</span><span>{issue.reason}</span>
          </a>)}
        </details>}
      </>;
    }
    if (id === 'favorites') {
      const list = servers.filter(s => favorites.includes(s.id));
      return list.length ? list.map(s => <a className={row} href={`#/servers/${s.id}`} key={s.id}>
        <span className="truncate">{s.name}</span>
        <span className="flex items-center gap-2 text-xs text-muted shrink-0">
          <span className={`size-2 rounded-full ${SERVER_INDICATOR_DOT[serverIndicator(s)]}`} />
          {SERVER_INDICATOR_LABEL[serverIndicator(s)]}
        </span>
      </a>) : <a className={muted} href="#/servers">Отметьте звёздочкой сервер в списке</a>;
    }
    if (!data) return <p className={muted}>{error ? 'Нет данных' : 'Загрузка…'}</p>;
    if (id === 'traffic') return <Traffic data={data} />;
    if (id === 'payments') return data.payments.length ? data.payments.map((p, i) =>
      <a className={row} href="#/providers" key={i}><span className="truncate">{p.name}</span>
        <span className="text-right shrink-0 text-xs"><span className={p.days_left! < 4 ? 'text-warn' : 'text-muted'}>{p.days_left === 0 ? 'Сегодня' : p.next_due}</span>
          {p.amount !== null && <span className="block font-mono">{(p.amount * (p.annual ? 12 : 1)).toLocaleString('ru-RU')} {p.currency}</span>}</span></a>)
      : <a href="#/providers" className={muted}>Указать даты оплаты у провайдеров</a>;
    return backup && <a onClick={onBackups} href="#/security" className="block space-y-3 text-sm">
      <p className={backup.enabled ? 'text-ok' : 'text-warn'}>{backup.enabled ? 'По расписанию' : 'Автокопирование выключено'}</p>
      <p>Загрузка: {date(backup.last)}</p><p>Проверка: {date(backup.verified)}</p>
      {(backup.failed || backup.verificationFailed) && <p className="text-warn">Открыть настройки и проверить ошибки</p>}
    </a>;
  };
  const serverList = <section className="bg-card border border-line rounded-2xl p-5 min-w-0">
    <h2 className="flex justify-between items-center font-semibold text-lg mb-2">
      Серверы <a href="#/servers" className="text-sm font-medium text-brand">Все серверы ({servers.length})</a>
    </h2>
    {servers.slice(0, 6).map(server => {
      const state = serverIndicator(server);
      const cpu = freshMetrics(server, now)?.cpu_percent;
      return <a key={server.id} href={`#/servers/${server.id}`} className={row}>
        <span className="flex-1 truncate font-medium">{server.name}<span className="block text-xs font-mono text-muted truncate">{server.host}</span></span>
        <StatusBadge tone={state === 'bad' || state === 'ok' || state === 'warn' ? state : 'neutral'}>{SERVER_INDICATOR_LABEL[state]}</StatusBadge>
        <span className="hidden sm:flex items-center gap-2 w-1/4 text-xs font-mono text-muted">
          ЦП <span className="rounded-full bg-line h-1 flex-1 overflow-hidden">
            {cpu != null && <span className="block h-full bg-brand" style={{ width: `${cpu}%` }} />}
          </span>{cpu == null ? '—' : `${Math.round(cpu)}%`}
        </span>
      </a>;
    })}
  </section>;
  return <div className="space-y-5">
    <section aria-label="Обзор сети" className="space-y-4">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <h1 className="text-2xl sm:text-3xl font-semibold">{servers.length ? title : 'Добро пожаловать в Velafall'}</h1>
        <time className="text-sm text-muted">
          {new Date(data ? data.hour * 3600000 : now).toLocaleDateString('ru-RU', { weekday: 'long', day: 'numeric', month: 'long' })}
        </time>
      </div>
      {offlineCount > 0 && lead && <a href={lead.href}
        className="flex items-center gap-3 bg-bad-soft text-bad p-3 rounded-lg text-sm hover:underline">
        <CircleAlert className="shrink-0" size={18} />
        <span className="wrap-anywhere">Нет связи с сервером {lead.title}
          {offlineCount > 1 && ` и ещё с ${offlineCount - 1}`}</span>
        <ArrowUpRight size={16} className="ml-auto shrink-0" />
      </a>}
      {servers.length > 0 && <div className="overview-grid">
        {showGraph ? <section data-block="traffic" className="min-w-0 rounded-2xl bg-card border border-line p-5">
          <h2 className="text-lg font-semibold mb-2">{headings.traffic}</h2>
          {renderBlock('traffic')}
        </section> : serverList}
        <FleetLoad servers={servers} now={now} />
      </div>}
      <div className={showGraph ? 'overview-grid' : ''}>
        {showGraph && serverList}
        <section className="min-w-0 bg-card border border-line rounded-2xl p-5">
          <h2 className="flex items-center justify-between font-semibold text-lg mb-2">
            Плагины <a href="#/plugins" className="text-brand text-sm font-medium" aria-label="Плагины: открыть каталог">Каталог</a>
          </h2>
          {!plugins.length && <p className={muted}>В каталоге можно подключить дополнительные сервисы.</p>}
          <div className={showGraph ? '' : 'grid gap-x-6 sm:grid-cols-2 xl:grid-cols-3'}>
            {plugins.map(plugin => {
              const Icon = getPluginIcon(plugin);
              return <a key={plugin.id} href={`#/plugins/${plugin.id}`} className={row}>
                <span data-plugin={plugin.id} className="plugin-glyph size-10 shrink-0 rounded-lg grid place-items-center"><Icon size={20} /></span>
                <span className="flex-1 truncate">{plugin.name}<span className="block text-muted text-xs truncate">{plugin.short_description}</span></span>
                <ArrowUpRight size={16} className="shrink-0 text-muted" />
              </a>;
            })}
          </div>
        </section>
      </div>
      {!!monitors?.total && <a href="#/uptime" className={`inline-block text-sm ${monitorIssue ? 'text-warn' : 'text-muted hover:text-ink'}`}>
        Мониторинг: в норме {monitors.up} из {monitors.total}
      </a>}
    </section>
    <div className="flex items-center justify-between gap-3 border-t border-line pt-3">
      <h2 className="font-semibold">Сводка</h2>
      <button aria-expanded={edit} onClick={() => setEdit(!edit)} className="flex gap-2 items-center min-h-10 text-muted hover:text-brand text-xs">
        <SlidersHorizontal size={15} />{edit ? 'Готово' : 'Настроить'}
      </button>
    </div>
    {loadError}
    {edit && <section className="bg-paper rounded-xl border border-line p-4">
      <button className="flex items-center gap-2 min-h-10 text-sm text-brand" onClick={reload}>
        <RefreshCw size={15} /> Обновить сводку
      </button>
      {layout.map((b, i) => <div key={b.id} draggable onDragStart={e => e.dataTransfer.setData('text/plain', String(i))}
        onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); move(parseInt(e.dataTransfer.getData('text/plain'), 10), i); }}
        className="flex items-center gap-2 text-xs flex-wrap border-b border-line py-1">
        <GripVertical size={15} className="cursor-grab text-faint" />
        <label className="flex gap-2 items-center flex-1 min-w-32"><input type="checkbox" checked={!b.hidden}
          onChange={() => setLayout(layout.map(x => x === b ? { ...x, hidden: !x.hidden } : x))} />{headings[b.id]}</label>
        <button className="min-h-10 text-muted" onClick={() => setLayout(layout.map(x => x === b ? { ...x, wide: !x.wide } : x))}>{b.wide ? 'Во всю ширину' : 'Компактно'}</button>
        <button className="size-10 grid place-items-center disabled:text-faint" aria-label={`Выше: ${headings[b.id]}`} disabled={!i} onClick={() => move(i, i - 1)}><ArrowUp size={15} /></button>
        <button className="size-10 grid place-items-center disabled:text-faint" aria-label={`Ниже: ${headings[b.id]}`} disabled={i === layout.length - 1} onClick={() => move(i, i + 1)}><ArrowDown size={15} /></button>
      </div>)}
      <button className="mt-3 text-xs text-muted" onClick={() => setLayout(null)}>Сбросить расположение</button>
    </section>}
    <div className="dashboard-stream">
      {visible.slice(showGraph ? 1 : 0).map(b => <section key={b.id} data-block={b.id} className={`min-w-0 ${b.wide ? 'stream-wide' : ''} ${b.id === 'widgets' ? 'empty:hidden' : 'bg-card border border-line rounded-2xl p-4 sm:p-5'}`}>
        {!['widgets', 'attention'].includes(b.id) && <div className="flex flex-wrap gap-x-3 items-center justify-between mb-2">
          <h2 className="font-semibold">{headings[b.id]}</h2>
          {b.id === 'events' && <a href="#/events" className="text-brand text-sm py-2">Все события</a>}
        </div>}
        {renderBlock(b.id)}
      </section>)}
    </div>
  </div>;
}
