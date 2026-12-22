import { useServerInventory } from '../hooks/useServerInventory';
import { ServerAgent } from './HostMonitor';
import type { MonitoredHost } from '../api/hosts';
import { ConvertToAgent } from './ConvertToAgent';
import { useMetricTime } from '../hooks/useMetricTime';
import { FilterBar, StatusBadge } from './ui/Controls';
import React, { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { Building2, Globe2, Map as MapIcon, LayoutGrid, ArrowRight, ArrowLeft, Search, RefreshCw, CheckSquare, Square, Tag, Power, Star, BarChart2 } from 'lucide-react';
import { useFavorites, usePreference } from '../hooks/usePreference';
import { useBulkServers, BULK_ACTION_LABEL } from './useBulkServers';
import type { Bridge, CatalogPluginItem, Client, PluginDashboardWidget, PluginWidgetTone, Server, Subscriber } from '../types';
import { api } from '../api';
import { nodeKey, type Selection } from '../topology/model';
import { TopologyMap } from './TopologyMap';
import { NodeDetails } from './NodeDetails';
import { NodeResources } from './NodeResources';
import { ServerMetricsCompareModal } from './ServerMetricsCompareModal';
import { NetworkOverview } from './NetworkOverview';
import { BridgeInspector, CountryInspector } from './TopologyInspectors';
import { ProbesCard } from './ProbesCard';
import { ProbeBadges } from './ProbeBadges';
import { NodeCountry } from './NodeCountry';
import { SERVER_INDICATOR_DOT, SERVER_INDICATOR_LABEL, serverIndicator, freshMetrics, fleetLoad } from '../serverHealth';
import { countryName } from '../utils';
import { useFeedback } from './ui/feedback-context';

const TopologyGlobe = lazy(() => import('./TopologyGlobe').then(({ TopologyGlobe }) => ({ default: TopologyGlobe })));
// Город тянет Three.js — грузится отдельным чанком, только когда выбран этот вид
const TopologyCity = lazy(() => import('./TopologyCity').then(({ TopologyCity }) => ({ default: TopologyCity })));
type ViewMode = 'overview' | 'map' | 'globe' | 'city';
type ServerStatusFilter = 'all' | 'ok' | 'attention' | 'bad';
type ServerSort = 'name' | 'status' | 'cpu' | 'disk';
const VIEW_KEY = 'dementia.servers.view.v2';
const SORT_KEY = 'dementia.servers.sort.v1';
const nameCollator = new Intl.Collator('ru', { sensitivity: 'base' });
const STATUS_SORT_RANK: Record<ReturnType<typeof serverIndicator>, number> = {
  bad: 0,
  warn: 1,
  idle: 2,
  installing: 3,
  ok: 4,
};

function readMode(): ViewMode {
  let stored: string | null = null;
  try {
    stored = window.localStorage.getItem(VIEW_KEY);
  } catch {
    // без localStorage — значение по умолчанию
  }
  if (stored === 'overview' || stored === 'map' || stored === 'globe' || stored === 'city') return stored;
  return 'overview';
}

function readSort(): ServerSort {
  let stored: string | null = null;
  try {
    stored = window.localStorage.getItem(SORT_KEY);
  } catch {
    // без localStorage — сортировка по имени
  }
  if (stored === 'status' || stored === 'cpu' || stored === 'disk') return stored;
  return 'name';
}

const compareServerNames = (a: Pick<Server,'id'|'name'>, b: Pick<Server,'id'|'name'>): number =>
  nameCollator.compare(a.name, b.name) || a.id - b.id;

const compareMetricDesc = (a: Server, b: Server, key: 'cpu_percent' | 'disk_percent'): number => {
  const av = a.metrics?.[key];
  const bv = b.metrics?.[key];
  if ((av === null || av === undefined) && (bv === null || bv === undefined)) return compareServerNames(a, b);
  if (av === null || av === undefined) return 1;
  if (bv === null || bv === undefined) return -1;
  return bv - av || compareServerNames(a, b);
};

function compareServers(a: Server, b: Server, sort: ServerSort): number {
  if (sort === 'status') {
    return STATUS_SORT_RANK[serverIndicator(a)] - STATUS_SORT_RANK[serverIndicator(b)] || compareServerNames(a, b);
  }
  if (sort === 'cpu') return compareMetricDesc(a, b, 'cpu_percent');
  if (sort === 'disk') return compareMetricDesc(a, b, 'disk_percent');
  return compareServerNames(a, b);
}

interface ServersViewProps {
  owner?: string;
  inventoryEnabled?: boolean;
  showList?: boolean;
  onAddServer?: () => void;
  readOnly?: boolean;
  /** Оператор: чтение нод, без bulk-операций и перезагрузки ОС (POST /api/servers/bulk и /reboot закрыты на сервере) */
  operator?: boolean;
  /** Активные плагины панели; если не передано — показываются все встроенные блоки */
  installedPlugins?: string[];
  /** Установленные элементы каталога с метаданными клиентских бандлов */
  catalogPlugins?: CatalogPluginItem[];
  servers: Server[];
  bridges: Bridge[];
  subscribers: Subscriber[];
  clients: Client[];
  selectedServerId: number | null;
  onSelectServer: (id: number | null) => void;
  onInstallServer: (server: Server) => void;
  onEditParams: (server: Server) => void;
  onServerDeleted: (id: number) => void;
  onEditServer: (server: Server) => void;
  onServerChanged: () => void;
  onAddClient: () => void;
  onShowQr: (clientId: number) => void;
  onClientUpdated: (client: Client) => void;
  onClientDeleted: (clientId: number) => void;
  onOpenBridges: () => void;
}

const statusDot = (server: Server): string => SERVER_INDICATOR_DOT[serverIndicator(server)];
const statusLabel = (server: Server): string => SERVER_INDICATOR_LABEL[serverIndicator(server)];
const cardError = (server: Server): string | null =>
  serverIndicator(server) === 'bad'
    ? server.monitor_error ?? server.last_error
    : server.status !== 'uninstalled' ? server.last_error : null;

const pctTone = (pct: number | null | undefined): string => {
  if (pct === null || pct === undefined) return 'text-faint';
  if (pct >= 90) return 'text-bad';
  if (pct >= 80) return 'text-warn';
  return 'text-ink';
};

const barTone = (pct: number | null | undefined): string => {
  if (pct === null || pct === undefined) return 'bg-faint/30';
  if (pct >= 90) return 'bg-bad';
  if (pct >= 80) return 'bg-warn';
  return 'bg-cyan/80';
};

const MiniBar: React.FC<{ label: string; percent: number | null | undefined }> = ({ label, percent }) => (
  <div className="space-y-1 min-w-0">
    <div className="flex items-baseline justify-between gap-1 text-xs">
      <span className="text-faint">{label}</span>
      <span className={`font-mono ${pctTone(percent)}`}>
        {percent !== null && percent !== undefined ? `${Math.round(percent)}%` : '—'}
      </span>
    </div>
    <div className="h-1 w-full rounded-full bg-soft overflow-hidden">
      <div
        className={`h-full rounded-full origin-left transition-transform ${barTone(percent)}`}
        style={{ transform: `scaleX(${Math.min(100, Math.max(0, percent ?? 0)) / 100})` }}
      />
    </div>
  </div>
);

const WIDGET_TONE_DOT: Record<PluginWidgetTone, string> = {
  ok: 'bg-ok',
  warn: 'bg-warn',
  bad: 'bg-bad',
  info: 'bg-info',
};

const WIDGET_TONE_TEXT: Record<PluginWidgetTone, string> = {
  ok: 'text-ok',
  warn: 'text-warn',
  bad: 'text-bad',
  info: 'text-info',
};

/** Компактные админские сводки runtime-плагинов SDK v5; гостю блок не показывается вообще */
export const PluginWidgetsRow: React.FC = () => {
  const [widgets, setWidgets] = useState<PluginDashboardWidget[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestId = useRef(0);

  const load = useCallback(async () => {
    const id = ++requestId.current;
    try {
      const data = await api.getPluginWidgets();
      if (id !== requestId.current) return;
      setWidgets(Array.isArray(data.widgets) ? data.widgets : []);
      setError(null);
    } catch (err: any) {
      if (id !== requestId.current) return;
      setError(err?.message || 'Не удалось загрузить сводки плагинов');
    } finally {
      if (id === requestId.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    queueMicrotask(() => void load());
    return () => {
      requestId.current += 1;
    };
  }, [load]);

  const refresh = () => {
    if (refreshing) return;
    setRefreshing(true);
    void load();
  };

  if (loading) {
    return (
      <section aria-label="Сводки плагинов" className="bg-card border border-line rounded-2xl p-4 space-y-3">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-xs font-medium text-muted">Сводки плагинов</h2>
          <span className="text-xs text-faint">Загрузка…</span>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3" aria-hidden="true">
          {[0, 1].map((item) => (
            <div key={item} className="h-20 rounded-xl bg-soft animate-pulse" />
          ))}
        </div>
      </section>
    );
  }

  if (error && widgets.length === 0) {
    return (
      <section aria-label="Сводки плагинов" className="bg-card border border-line rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-xs font-medium text-muted">Сводки плагинов</h2>
          <p role="alert" className="text-xs text-bad mt-1">{error}</p>
        </div>
        <button
          type="button"
          onClick={refresh}
          disabled={refreshing}
          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-soft hover:bg-soft-2 border border-line text-xs font-medium text-ink transition disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          Повторить
        </button>
      </section>
    );
  }

  if (widgets.length === 0) return null;

  return (
    <section aria-label="Сводки плагинов" className="space-y-2.5">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2 min-w-0">
          <h2 className="text-xs font-medium text-muted">Сводки плагинов</h2>
          {error && <span role="alert" className="text-xs text-bad truncate">{error}</span>}
        </div>
        <button
          type="button"
          aria-label="Обновить сводки плагинов"
          onClick={refresh}
          disabled={refreshing}
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-card hover:bg-soft border border-line text-xs text-muted hover:text-ink transition disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          Обновить
        </button>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
        {widgets.map((widget) => (
          <article key={`${widget.plugin_id}:${widget.id}`} className="bg-card border border-line rounded-2xl px-4 py-3 min-w-0">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs text-faint truncate">{widget.title}</h3>
              <span aria-hidden="true" className={`w-2 h-2 rounded-full shrink-0 ${WIDGET_TONE_DOT[widget.tone] ?? WIDGET_TONE_DOT.info}`} />
            </div>
            <div className={`mt-1 text-lg font-semibold font-mono tabular-nums truncate ${WIDGET_TONE_TEXT[widget.tone] ?? WIDGET_TONE_TEXT.info}`}>
              {widget.value}
            </div>
            <p className="mt-0.5 text-xs text-muted line-clamp-2 break-words">{widget.detail}</p>
          </article>
        ))}
      </div>
    </section>
  );
};

/**
 * Раздел «Серверы» (Вариант A):
 * - selectedServerId === null → страница «Обзор серверов» (сетка карточек с ресурсами или Карта / Глобус / Город);
 * - selectedServerId !== null → отдельная просторная страница выбранного сервера (ресурсы + графики, протокол, доп. сервисы).
 * Список пользователей/клиентов вынесен в отдельный раздел «Пользователи и подписки».
 */
export const ServersView: React.FC<ServersViewProps> = (props) => {
  const { bridges, subscribers, selectedServerId, onSelectServer, onServerChanged } = props;
  const { bulkMode, setBulkMode, selectedIds, setSelectedIds, bulkTag, setBulkTag, bulkBusy, bulkReport, setBulkReport, toggleSelect, runBulk, retryBulkFailures } = useBulkServers(onServerChanged);
  const inventory = useServerInventory(props.servers, !!props.inventoryEnabled && !props.readOnly && !props.operator);
  const servers = props.servers.map(server => {
    const host = inventory.byServer.get(server.id);
    // Keep service errors separate from reachability of machines without SSH.
    if (!host || (!server.agent_managed && (server.has_ssh_key || server.has_ssh_password)) ||
        server.installing || server.status === 'installing') return server;
    const indicator = !host.online ? 'bad' : serverIndicator(server) === 'warn' ? 'warn' : 'ok';
    return { ...server, indicator } as Server;
  });
  const [mode, setMode] = useState<ViewMode>(props.showList || !servers.length ? 'overview' : readMode);
  const changed = () => { inventory.refresh(); onServerChanged(); };
  const agentCard = (server: Server) => {
    const host = inventory.byServer.get(server.id);
    return host && <div className="mx-4 border-t border-line">
      <ServerAgent key={host.id} {...inventory} host={host} linked onChanged={onServerChanged} />
    </div>;
  };
  const [selection, setSelection] = useState<Selection | null>(null);
  const [serverQuery, setServerQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<ServerStatusFilter>('all');
  const [tagFilter, setTagFilter] = useState<string | null>(null);
  const [serverSort, setServerSort] = useState<ServerSort>(readSort);
  const [favorites, setFavorites] = useFavorites(props.owner ?? 'local');
  const [onlyFavorites, setOnlyFavorites] = useState(false);
  const [presets, setPresets] = usePreference<{ status: ServerStatusFilter; tag: string | null; favorites: boolean; sort: ServerSort }[]>(
    `dementia.filters.${props.owner ?? 'local'}`, [], items => Array.isArray(items) && items.every(p =>
      ['all', 'ok', 'attention', 'bad'].includes(p.status) && ['name', 'status', 'cpu', 'disk'].includes(p.sort)
      && (p.tag === null || typeof p.tag === 'string') && typeof p.favorites === 'boolean'));
  const now = useMetricTime();
  const [rebootingIds, setRebootingIds] = useState<Record<number, boolean>>({});
  const [metricsCompareOpen, setMetricsCompareOpen] = useState(false);
  const inspectorRef = useRef<HTMLDivElement>(null);
  const { toast, confirm } = useFeedback();

  const handleRebootServer = async (server: Server) => {
    if (rebootingIds[server.id]) return;
    const ok = await confirm({
      title: 'Перезагрузить сервер?',
      message: `Отправить команду перезагрузки ОС на «${server.name}»?\n\nСервисы будут недоступны 1–2 минуты, пока сервер запускается.`,
      danger: true,
      confirmLabel: 'Перезагрузить',
    });
    if (!ok) return;
    setRebootingIds((prev) => ({ ...prev, [server.id]: true }));
    try {
      const res = await api.rebootServer(server.id);
      toast(res.message ?? `Команда перезагрузки отправлена на «${server.name}»`, 'success');
    } catch (err: any) {
      toast(err?.message || 'Ошибка перезагрузки сервера', 'error');
    } finally {
      setRebootingIds((prev) => {
        const next = { ...prev };
        delete next[server.id];
        return next;
      });
    }
  };

  const allTags = Array.from(
    new Map(
      servers.flatMap((s) => s.tags ?? []).map((t) => [t.toLowerCase(), t]),
    ).values(),
  ).sort((a, b) => nameCollator.compare(a, b));

  const changeSort = (next: ServerSort) => {
    setServerSort(next);
    try {
      window.localStorage.setItem(SORT_KEY, next);
    } catch {
      // без запоминания сортировка работает до перезагрузки страницы
    }
  };

  const changeMode = (next: ViewMode) => {
    setMode(next);
    try {
      window.localStorage.setItem(VIEW_KEY, next);
    } catch {
      // без запоминания режима панель работает так же
    }
  };

  // Esc снимает выделение на карте, пока не открыто модальное окно
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('[role="dialog"]')) setSelection(null);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  const activeServer = selectedServerId !== null ? servers.find((s) => s.id === selectedServerId) ?? null : null;
  const localServers = servers.filter((server) => server.remote_panel_id === null);
  const canCompareMetrics = !props.readOnly && !props.operator && localServers.length >= 2;
  const compareButton = canCompareMetrics ? (
    <button
      type="button"
      onClick={() => setMetricsCompareOpen(true)}
      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-card border border-line text-xs text-muted hover:text-ink transition"
    >
      <BarChart2 className="w-3.5 h-3.5" />
      <span>Сравнить</span>
    </button>
  ) : null;

  // Мобильные чипы подвкладок («Обзор» + каждый сервер)
  const mobileSubtabs = (
    <div
      data-guest-ok
      role="tablist"
      aria-label="Переключение серверов"
      className="lg:hidden flex items-center gap-1.5 overflow-x-auto pb-1 -mx-1 px-1"
    >
      <button
        type="button"
        role="tab"
        aria-selected={activeServer === null}
        onClick={() => onSelectServer(null)}
        className={`shrink-0 px-3 py-1.5 rounded-lg text-xs font-medium border transition ${
          activeServer === null
            ? 'bg-brand-soft border-brand/40 text-brand'
            : 'bg-card border-line text-muted hover:text-ink'
        }`}
      >
        Обзор
      </button>
      {servers.map((s) => {
        const isCurrent = activeServer?.id === s.id;
        return (
          <button
            key={s.id}
            type="button"
            role="tab"
            aria-label={`${s.name}: ${statusLabel(s)}`}
            aria-selected={isCurrent}
            onClick={() => onSelectServer(s.id)}
            className={`shrink-0 flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs border transition ${
              isCurrent
                ? 'bg-brand-soft border-brand/40 text-brand font-medium'
                : 'bg-card border-line text-muted hover:text-ink'
            }`}
          >
            <span aria-hidden="true" title={statusLabel(s)} className={`w-1.5 h-1.5 rounded-full shrink-0 ${statusDot(s)}`} />
            <span className="max-w-36 truncate">{s.name}</span>
          </button>
        );
      })}
    </div>
  );

  // ===== Отдельная страница выбранного сервера =====
  if (activeServer) {
    const hasLocalResources = activeServer.remote_panel_id === null;
    const activeBadges = activeServer.plugin_badges ?? [];
    return (
      <div className="space-y-4">
        {mobileSubtabs}

        <div className="hidden lg:flex items-center justify-between gap-3">
          <button
            type="button"
            data-guest-ok
            onClick={() => onSelectServer(null)}
            className="inline-flex items-center gap-1.5 text-xs text-muted hover:text-ink transition"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Ко всем серверам</span>
          </button>
        </div>

        <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
          {/* Левая колонка: управление сервером и статистика ресурсов */}
          <div className="xl:col-span-8 space-y-4">
            <div className="bg-card border border-line rounded-2xl p-4 sm:p-5">
              <NodeDetails
                key={activeServer.id}
                server={activeServer}
                showResources={false}
                canManageServer={!props.operator && !props.readOnly}
                canReboot={!props.readOnly && !props.operator}
                canSyncServer={props.operator}
                canEditTags={props.operator}
                onServerDeleted={(id) => {
                  onSelectServer(null);
                  props.onServerDeleted(id);
                }}
                onEditServer={props.onEditServer}
                onServerChanged={changed}
              />
              {agentCard(activeServer)}
            </div>

            {hasLocalResources && (
              <div className="bg-card border border-line rounded-2xl p-4 sm:p-5">
                <NodeResources key={`res-${activeServer.id}`} server={activeServer} />
              </div>
            )}
          </div>

          {/* Правая колонка: расположение и сводка установленных сервисов */}
          <div className="xl:col-span-4 space-y-4">
            <div className="bg-card border border-line rounded-2xl p-4 sm:p-5 space-y-3">
              <h3 className="text-xs font-medium text-muted">Расположение и сервисы</h3>
              <NodeCountry key={`country-${activeServer.id}`} server={activeServer} readOnly={props.readOnly || props.operator} onChanged={props.onServerChanged} />
              <div className="pt-2 border-t border-line/70 space-y-2 text-xs">
                <div className="text-muted">Установленные сервисы</div>
                {activeBadges.length > 0 ? (
                  <div className="flex flex-wrap gap-1.5">
                    {activeBadges.map((badge) => (
                      <span key={badge} className="px-2.5 py-1 rounded-full bg-soft border border-line text-ink font-medium">
                        {badge}
                      </span>
                    ))}
                  </div>
                ) : (
                  <p className="text-faint">На этом сервере сервисы плагинов пока не развёрнуты.</p>
                )}
                <p className="text-faint">
                  Установка и настройка сервисов выполняется в разделах соответствующих плагинов в боковом меню.
                </p>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // ===== Страница «Обзор серверов» =====
  const valid =
    selection &&
    (selection.kind === 'server'
      ? servers.some((s) => s.id === selection.id)
      : selection.kind === 'bridge'
        ? bridges.some((b) => b.id === selection.id)
        : true)
      ? selection
      : null;

  const selectOnMap = (next: Selection | null) => {
    setSelection(next);
    if (next && window.matchMedia('(max-width: 1023px)').matches) {
      requestAnimationFrame(() => inspectorRef.current?.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth', block: 'start' }));
    }
  };

  const mapSelectedServer = valid?.kind === 'server' ? servers.find((s) => s.id === valid.id) ?? null : null;

  const toggle = (
    <div className="grid grid-cols-4 rounded-lg bg-paper border border-line p-0.5 w-full sm:w-auto" role="group" aria-label="Режим раздела" data-guest-ok>
      {(
        [
          ['overview', 'Список', LayoutGrid],
          ['map', 'Карта', MapIcon],
          ['globe', 'Глобус', Globe2],
          ['city', 'Город', Building2],
        ] as const
      ).map(([id, label, Icon]) => (
        <button
          key={id}
          type="button"
          onClick={() => changeMode(id)}
          aria-pressed={mode === id}
          className={`flex items-center justify-center gap-1.5 sm:px-3 min-h-10 rounded-md text-xs font-medium transition ${
            mode === id ? 'bg-brand-soft text-brand' : 'text-muted hover:text-ink'
          }`}
        >
          <Icon className="hidden sm:block w-3.5 h-3.5" />
          {label}
        </button>
      ))}
    </div>
  );

  // Сводные метрики для обзора
  const { online: onlineCount, cpu: avgCpu, ram: avgRam, cpuCount, ramCount } = fleetLoad(servers, now);
  const offline = servers.filter((s) => serverIndicator(s) === 'bad');
  const warningCount = servers.filter((s) => serverIndicator(s) === 'warn').length;
  const maxDiskServer = servers.reduce<Server | null>((best, s) => {
    const pct = freshMetrics(s, now)?.disk_percent;
    if (pct === null || pct === undefined) return best;
    const bestPct = best?.metrics?.disk_percent ?? -1;
    return pct > bestPct ? s : best;
  }, null);

  const standalone = bulkMode ? [] : inventory.standalone;
  const total = standalone.length + servers.length;
  const online = onlineCount + standalone.filter(h => h.online).length;
  const normalizedServerQuery = serverQuery.trim().toLowerCase();
  const matchesServerQuery = (server: Server): boolean => {
    if (!normalizedServerQuery) return true;
    const countryText = server.country ? `${server.country} ${countryName(server.country)}`.toLowerCase() : '';
    const agent = inventory.byServer.get(server.id);
    return [server.name, server.host, countryText, agent?.hostname ?? '', agent?.name ?? ''].some((value) => value.toLowerCase().includes(normalizedServerQuery));
  };
  const attentionServer = (server: Server): boolean => ['warn', 'idle', 'installing'].includes(serverIndicator(server));
  const queryMatchedServers = servers.filter(s => (!onlyFavorites || favorites.includes(s.id)) && matchesServerQuery(s)
    && (!tagFilter || s.tags?.some(t => t.toLowerCase() === tagFilter.toLowerCase())));
  const matchedHosts = standalone.filter(h => !onlyFavorites && !tagFilter &&
    [h.name, h.hostname].some(value => value.toLowerCase().includes(normalizedServerQuery)));
  const statusCounts: Record<ServerStatusFilter, number> = {
    all: matchedHosts.length + queryMatchedServers.length,
    ok: matchedHosts.filter(h => h.online).length + queryMatchedServers.filter((s) => serverIndicator(s) === 'ok').length,
    attention: queryMatchedServers.filter(attentionServer).length,
    bad: matchedHosts.filter(h => !h.online).length + queryMatchedServers.filter((s) => serverIndicator(s) === 'bad').length,
  };
  const visibleServers = queryMatchedServers.filter((server) => {
    if (statusFilter === 'all') return true;
    if (statusFilter === 'ok') return serverIndicator(server) === 'ok';
    if (statusFilter === 'bad') return serverIndicator(server) === 'bad';
    return attentionServer(server);
  }).sort((a, b) => compareServers(a, b, serverSort));
  const cards: (Server | MonitoredHost)[] = [
    ...visibleServers,
    ...matchedHosts.filter(h => statusFilter === 'all' || statusFilter === (h.online ? 'ok' : 'bad')),
  ];
  if (matchedHosts.length) {
    const rank = (s: Server | MonitoredHost) => 'hostname' in s ? (s.online ? 4 : 0) : STATUS_SORT_RANK[serverIndicator(s)];
    const usage = (s: Server | MonitoredHost) => {
      if (!('hostname' in s)) return (serverSort === 'cpu' ? s.metrics?.cpu_percent : s.metrics?.disk_percent) ?? -1;
      const m = s.metrics;
      return serverSort === 'disk' && m?.diskTotalBytes ? 100 * (1 - m.diskFreeBytes / m.diskTotalBytes) : -1;
    };
    cards.sort((a,b) => (serverSort === 'status' ? rank(a) - rank(b) : serverSort === 'name' ? 0 : usage(b) - usage(a))
      || compareServerNames(a,b));
  }
  const resetServerFilters = () => {
    setOnlyFavorites(false);
    setServerQuery('');
    setStatusFilter('all');
    setTagFilter(null);
  };

  const outage = offline.length > 0 && (
    <button type="button" data-guest-ok disabled={bulkBusy}
      className="flex items-center justify-between w-full rounded-lg bg-bad-soft text-bad text-sm font-medium gap-3 p-3 text-left hover:underline"
      onClick={() => {
        if (offline.length === 1) return onSelectServer(offline[0].id);
        resetServerFilters();
        setStatusFilter('bad');
        changeMode('overview');
      }}>
      <span className="wrap-anywhere">Нет связи: {offline.length === 1 ? offline[0].name : offline.length}</span>
      <ArrowRight size={16} className="shrink-0" />
    </button>
  );

  if (mode === 'overview') {
    return (
      <div className="space-y-3 sm:space-y-4">
        {outage}

        <div className="flex items-center justify-between gap-2 flex-wrap">
          {toggle}
          <div className="flex items-center gap-2 flex-wrap">
            {props.inventoryEnabled && <button type="button" className="grid place-items-center min-h-10 min-w-10 text-muted hover:text-brand"
              aria-label="Обновить мониторинг" onClick={changed}><RefreshCw size={16} /></button>}
            {compareButton}
            {!props.readOnly && !props.operator && servers.length > 0 && (
            <button
              type="button"
              disabled={bulkBusy}
              onClick={() => { setBulkMode((v) => !v); setSelectedIds([]); setBulkReport(null); }}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs border transition disabled:opacity-40 ${
                bulkMode ? 'bg-brand text-on-accent border-brand font-semibold' : 'bg-card border-line text-muted hover:text-ink'
              }`}
            >
              <CheckSquare className="w-3.5 h-3.5" />
              <span>{bulkMode ? 'Готово' : 'Выбрать'}</span>
            </button>
          )}
          </div>
        </div>

        {bulkMode && !props.readOnly && !props.operator && (
          <div className="bg-card border border-line rounded-2xl p-3.5 flex flex-wrap items-center gap-2.5">
            <span className="text-xs text-muted font-medium">Выбрано: <span className="font-mono text-ink">{selectedIds.length}</span></span>
            <button
              type="button"
              disabled={bulkBusy}
              onClick={() => setSelectedIds(visibleServers.map((s) => s.id))}
              className="px-2.5 py-1.5 rounded-lg bg-paper border border-line text-xs text-muted hover:text-ink disabled:opacity-40"
            >
              Все ({visibleServers.length})
            </button>
            <button
              type="button"
              disabled={bulkBusy}
              onClick={() => setSelectedIds([])}
              className="px-2.5 py-1.5 rounded-lg bg-paper border border-line text-xs text-muted hover:text-ink disabled:opacity-40"
            >
              Сбросить
            </button>
            <div className="flex items-center gap-1.5 flex-1 min-w-44">
              <input
                value={bulkTag}
                onChange={(e) => setBulkTag(e.target.value)}
                disabled={bulkBusy}
                maxLength={32}
                placeholder="Тег (например, EU)"
                className="flex-1 min-w-0 bg-paper border border-line rounded-lg px-2.5 py-1.5 text-xs text-ink placeholder-faint focus:outline-none focus:border-brand disabled:opacity-40"
              />
              <button
                type="button"
                disabled={bulkBusy || selectedIds.length === 0 || !bulkTag.trim()}
                onClick={() => void runBulk('add_tag')}
                className="px-3 py-1.5 rounded-lg bg-paper border border-line text-xs text-ink hover:bg-soft disabled:opacity-40"
              >
                + Тег
              </button>
              <button
                type="button"
                disabled={bulkBusy || selectedIds.length === 0 || !bulkTag.trim()}
                onClick={() => void runBulk('remove_tag')}
                className="px-3 py-1.5 rounded-lg bg-paper border border-line text-xs text-muted hover:text-ink hover:bg-soft disabled:opacity-40"
              >
                − Тег
              </button>
            </div>
            <button
              type="button"
              disabled={bulkBusy || selectedIds.length === 0}
              onClick={() => void runBulk('sync')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-brand text-on-accent text-xs font-semibold btn-press disabled:opacity-40"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${bulkBusy ? 'animate-spin' : ''}`} />
              <span>Синхронизировать</span>
            </button>

            {bulkReport && (
              <div className="basis-full space-y-2 pt-1" aria-live="polite" data-testid="bulk-report">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs">
                  <span className="text-muted font-medium">{BULK_ACTION_LABEL[bulkReport.action]}</span>
                  <span className="font-mono text-ink">{bulkReport.processed}/{bulkReport.total}</span>
                  <span className="text-faint">успешно: <span className="font-mono text-ok">{bulkReport.okCount}</span></span>
                  {bulkReport.failures.length > 0 && (
                    <span className="text-bad">ошибок: <span className="font-mono">{bulkReport.failures.length}</span></span>
                  )}
                  {!bulkBusy && bulkReport.processed === bulkReport.total && bulkReport.failures.length === 0 && (
                    <span className="text-ok">Готово</span>
                  )}
                  {!bulkBusy && bulkReport.failures.length > 0 && (
                    <button
                      type="button"
                      onClick={retryBulkFailures}
                      className="px-2.5 py-1 rounded-lg bg-soft hover:bg-soft-2 border border-line text-xs font-medium text-ink transition"
                    >
                      Повторить неудачные ({bulkReport.failures.length})
                    </button>
                  )}
                </div>
                {(bulkBusy || bulkReport.processed < bulkReport.total) && (
                  <div
                    role="progressbar"
                    aria-label="Прогресс групповой операции"
                    aria-valuemin={0}
                    aria-valuemax={bulkReport.total}
                    aria-valuenow={bulkReport.processed}
                    className="h-1.5 w-full rounded-full bg-soft overflow-hidden"
                  >
                    <div
                      className="h-full rounded-full bg-brand origin-left transition-transform"
                      style={{ transform: `scaleX(${bulkReport.processed / Math.max(1, bulkReport.total)})` }}
                    />
                  </div>
                )}
                {bulkReport.failures.length > 0 && (
                  <ul className="max-h-28 overflow-y-auto space-y-1 pr-1" aria-label="Ошибки групповой операции">
                    {bulkReport.failures.map((failure) => {
                      const failedServer = servers.find((server) => server.id === failure.id);
                      return (
                        <li key={failure.id} className="text-xs text-bad break-words">
                          <span className="font-mono">{failedServer?.name ?? `Сервер #${failure.id}`}</span>: {failure.error}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            )}
          </div>
        )}

        {total >= 2 && (
          <div data-guest-ok className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto] xl:grid-cols-[minmax(0,1fr)_auto_auto] items-center">
            <label className="relative flex-1 min-w-0">
              <span className="sr-only">Поиск серверов</span>
              <Search className="w-4 h-4 text-faint absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={serverQuery}
                onChange={(e) => setServerQuery(e.target.value)}
                placeholder="Имя, хост или страна"
                className="w-full bg-paper border border-line rounded-lg pl-9 pr-3 py-2 text-xs text-ink placeholder-faint focus:outline-none focus:border-brand transition"
              />
            </label>
            <label className="flex items-center gap-2 text-xs text-faint shrink-0">
              <span>Сортировка</span>
              <select
                aria-label="Сортировка серверов"
                value={serverSort}
                onChange={(e) => changeSort(e.target.value as ServerSort)}
                className="bg-paper border border-line rounded-lg px-2.5 py-2 text-xs text-ink focus:outline-none focus:border-brand transition"
              >
                <option value="name">По имени</option>
                <option value="status">Проблемные сверху</option>
                <option value="cpu">По ЦП</option>
                <option value="disk">По диску</option>
              </select>
            </label>
            <FilterBar data-guest-ok className="grid grid-cols-2 sm:flex sm:col-span-2 xl:col-span-1" role="group" aria-label="Фильтр серверов по статусу">
              {([
                ['all', 'Все'],
                ['ok', 'В сети'],
                ['attention', 'Проверить'],
                ['bad', 'Нет связи'],
              ] as const).map(([id, label]) => {
                const active = statusFilter === id;
                return (
                  <button
                    key={id}
                    type="button"
                    aria-label={label}
                    title={id === 'attention' ? 'Мало места, ожидание опроса или установка' : undefined}
                    aria-pressed={active}
                    onClick={() => setStatusFilter(id)}
                    className={`inline-flex items-center justify-between gap-1.5 px-3 min-h-10 rounded-lg text-xs border transition ${
                      active ? 'bg-brand-soft border-brand/40 text-brand font-medium' : 'bg-paper border-line text-muted hover:text-ink'
                    }`}
                  >
                    <span>{label}</span>
                    <span aria-hidden="true" className="font-mono tabular-nums text-faint">{statusCounts[id]}</span>
                  </button>
                );
              })}
            </FilterBar>
          </div>
        )}

        {((props.owner && servers.length > 0) || allTags.length > 0) && (
          <details className="text-sm text-muted" data-guest-ok>
            <summary className="cursor-pointer hover:text-brand py-2">
              {props.owner ? 'Избранное и фильтры' : 'Теги'}
              {onlyFavorites && ', избранное'}{tagFilter && `, ${tagFilter}`}
            </summary>
            <div className="space-y-3 py-2">
              {mobileSubtabs}
              {props.owner && <div className="flex flex-wrap items-center gap-2 text-xs">
                <button data-guest-ok aria-pressed={onlyFavorites} onClick={() => setOnlyFavorites(!onlyFavorites)}
                  className={`inline-flex gap-2 items-center min-h-10 rounded-lg border border-line px-3 ${onlyFavorites ? 'text-warn bg-warn-soft' : 'text-muted'}`}>
                  <Star size={15} /> Избранное: {servers.filter(s => favorites.includes(s.id)).length}
                </button>
                <button data-guest-ok className="min-h-10 px-3 text-muted hover:text-ink" onClick={() => {
                  const preset = { status: statusFilter, tag: tagFilter, favorites: onlyFavorites, sort: serverSort };
                  setPresets(list => [preset, ...list.filter(p => JSON.stringify(p) !== JSON.stringify(preset))].slice(0, 8));
                }}>Сохранить фильтры и сортировку</button>
                {presets.map((p, i) => <span key={i} className="inline-flex bg-card border border-line rounded-lg">
                  <button data-guest-ok className="px-3 min-h-10 break-all" onClick={() => {
                    setServerQuery(''); setStatusFilter(p.status); setTagFilter(p.tag); setOnlyFavorites(p.favorites); changeSort(p.sort);
                  }}>{[p.favorites && 'Избранное', p.tag, { all: 'Все', ok: 'В сети', attention: 'Проверить', bad: 'Нет связи' }[p.status],
                    { name: 'имя', status: 'статус', cpu: 'ЦП', disk: 'диск' }[p.sort]].filter(Boolean).join(', ')}</button>
                  <button data-guest-ok aria-label={`Удалить фильтр ${i + 1}`} className="min-w-10 text-muted hover:text-bad"
                    onClick={() => setPresets(list => list.filter((_, index) => index !== i))}>×</button>
                </span>)}
              </div>}
              {allTags.length > 0 && (
                <div className="flex items-center gap-1.5 flex-wrap" role="group" aria-label="Фильтр серверов по тегам">
                  <Tag className="w-3.5 h-3.5 text-faint shrink-0" />
                  <button
                    type="button"
                    onClick={() => setTagFilter(null)}
                    className={`px-2.5 py-1 rounded-lg text-xs border transition ${
                      tagFilter === null ? 'bg-brand-soft border-brand/40 text-brand font-medium' : 'bg-paper border-line text-muted hover:text-ink'
                    }`}
                  >
                    Все теги
                  </button>
                  {allTags.map((tag) => {
                    const active = tagFilter?.toLowerCase() === tag.toLowerCase();
                    return (
                      <button
                        key={tag}
                        type="button"
                        onClick={() => setTagFilter(active ? null : tag)}
                        className={`px-2.5 py-1 rounded-lg text-xs border transition ${
                          active ? 'bg-brand-soft border-brand/40 text-brand font-medium' : 'bg-paper border-line text-muted hover:text-ink'
                        }`}
                      >
                        {tag}
                      </button>
                    );
                  })}
                </div>
              )}

            </div>
          </details>
        )}

        <div className="flex flex-wrap gap-x-5 gap-y-2 border-y border-line py-3 text-xs text-muted">
          <span>Вся сеть: доступны <strong className="font-mono text-ink">{online}/{total}</strong></span>
          {warningCount > 0 && <span className="text-warn">Мало места: {warningCount}</span>}
          {avgCpu != null && <span>Средний ЦП <strong className={pctTone(avgCpu)}>{avgCpu}%</strong> ({cpuCount} из {servers.length})</span>}
          {avgRam != null && <span>Средняя ОЗУ <strong className={pctTone(avgRam)}>{avgRam}%</strong> ({ramCount} из {servers.length})</span>}
          {maxDiskServer && <span className="wrap-anywhere">Диск (макс.) {Math.round(maxDiskServer.metrics!.disk_percent!)}% на {maxDiskServer.name}</span>}
          {!standalone.length && avgCpu == null && avgRam == null && !maxDiskServer && <span>Нет свежих замеров</span>}
        </div>

        {!props.readOnly && !props.operator && <PluginWidgetsRow />}

        {/* Карточки серверов */}
        {inventory.error && <p role="alert" className="text-sm text-warn">{inventory.error}</p>}
        {inventory.loading && <p role="status" className="text-sm text-muted">Обновляем метрики…</p>}
        {cards.length > 0 ? (
        <div className="fleet-list" role="list" aria-label="Список серверов">
          {cards.map((s) => {
            if ('hostname' in s) return <div key={'host-' + s.id} role="listitem" aria-label={'Сервер ' + s.name}
              className="bg-card border border-line rounded-xl px-4 min-w-0">
              <ServerAgent {...inventory} host={s} onChanged={onServerChanged} />
            </div>;
            const agent = inventory.byServer.get(s.id);
            const metrics = freshMetrics(s, now);
            const isSelected = bulkMode && selectedIds.includes(s.id);
            const isRebooting = Boolean(rebootingIds[s.id]);
            const canReboot = !props.readOnly && !props.operator && !bulkMode && s.remote_panel_id === null && s.status !== 'installing';
            return (
            <div
              key={s.id}
              role="listitem"
              aria-label={`Сервер ${s.name}: ${statusLabel(s)}`}
              className={`group min-w-0 bg-card border rounded-xl transition ${
                isSelected ? 'border-brand bg-soft/30' : 'border-line hover:border-muted/50'
              }`}
            >
            <div className="flex flex-col lg:flex-row lg:items-center">
            <button
              type="button"
              aria-pressed={bulkMode ? isSelected : undefined}
              disabled={bulkBusy}
              aria-label={`Сервер ${s.name}: ${statusLabel(s)}`}
              data-guest-ok
              onClick={() => (bulkMode ? toggleSelect(s.id) : onSelectServer(s.id))}
              className="fleet-view min-w-0 flex-1 text-left p-4 cursor-pointer rounded-xl focus:outline-none focus-visible:ring-2 focus-visible:ring-brand/60"
            >
              <div className="min-w-0 space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      {bulkMode ? (
                        isSelected ? <CheckSquare className="w-4 h-4 text-ink shrink-0" /> : <Square className="w-4 h-4 text-faint shrink-0" />
                      ) : (
                        <span aria-hidden="true" title={statusLabel(s)} className={`w-2 h-2 rounded-full shrink-0 ${statusDot(s)}`} />
                      )}
                      <span className="text-sm font-semibold text-ink truncate">{s.name}</span>
                      {s.remote_panel_id === null && <StatusBadge>{s.agent_managed || (agent && !s.has_ssh_key && !s.has_ssh_password)
                        ? 'Агент' : agent ? 'SSH · агент метрик' : s.has_ssh_key || s.has_ssh_password ? 'SSH' : 'Нет доступа'}</StatusBadge>}
                    </div>
                    <div className="text-xs font-mono text-faint mt-0.5 pl-4 truncate">{s.host}</div>
                  </div>
                  {s.plugin_badges && s.plugin_badges.length > 0 && (
                    <span className="shrink-0 max-w-36 truncate rounded-full bg-soft border border-line px-2 py-0.5 text-xs text-muted">
                      {s.plugin_badges[0]}{s.plugin_badges.length > 1 ? ` +${s.plugin_badges.length - 1}` : ''}
                    </span>
                  )}
                </div>
                {s.tags && s.tags.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {s.tags.slice(0, 4).map((tag) => (
                      <span key={tag} className="px-2 py-0.5 rounded-md bg-paper border border-line text-xs text-muted">
                        {tag}
                      </span>
                    ))}
                    {s.tags.length > 4 && <span className="text-xs text-faint">+{s.tags.length - 4}</span>}
                  </div>
                )}
              </div>
              {s.remote_panel_id === null ? metrics ? (
                <div className="grid grid-cols-3 gap-3">
                  <MiniBar label="ЦП" percent={metrics.cpu_percent} />
                  <MiniBar label="ОЗУ" percent={metrics.ram_percent} />
                  <MiniBar label="Диск" percent={metrics.disk_percent} />
                </div>
              ) : (
                agent ? <span className="text-xs text-muted truncate">{agent.hostname}</span> : <span className="text-xs text-muted">{s.metrics ? 'Последний замер устарел или сервер недоступен' : 'Нет измерений'}</span>
              ) : (
                <div className="text-xs text-muted bg-paper border border-line rounded-lg px-3 py-2 truncate">
                  Нода партнёра · {s.remote_panel_name}
                </div>
              )}

              {serverIndicator(s) !== 'ok' && <StatusBadge tone={serverIndicator(s) === 'bad' ? 'bad' : 'warn'}>{statusLabel(s)}</StatusBadge>}
              {cardError(s) && (
                <div className="text-xs text-bad truncate">{cardError(s)}</div>
              )}
            </button>

              <div className="mx-4 pb-3 pt-2.5 border-t border-line/70 flex flex-wrap items-center justify-between gap-2 text-xs lg:ml-0 lg:pl-4 lg:border-t-0 lg:border-l lg:w-80">
                <div className="min-w-0 flex items-center gap-1.5 overflow-hidden">
                  {s.probes && s.probes.length > 0 ? (
                    <ProbeBadges probes={s.probes} showRtt />
                  ) : (
                    !s.agent_managed && s.ssh_port != null && (s.has_ssh_key || s.has_ssh_password) && <span className="text-faint font-mono">SSH :{s.ssh_port}</span>
                  )}
                </div>
                <div className="flex items-center gap-1.5 flex-wrap max-w-full">
                  {props.owner && !bulkMode && <button data-guest-ok aria-label={`Избранное: ${s.name}`}
                    aria-pressed={favorites.includes(s.id)} className="grid place-items-center min-h-10 min-w-10 text-muted aria-pressed:text-warn"
                    onClick={() => setFavorites(ids => ids.includes(s.id) ? ids.filter(id => id !== s.id) : [...ids, s.id])}>
                    <Star size={16} fill={favorites.includes(s.id) ? 'currentColor' : 'none'} />
                  </button>}
                  {canReboot && <ConvertToAgent quick server={s} onChanged={changed} disabled={isRebooting} />}
                  {canReboot && (
                    <details className="min-w-0">
                      <summary className="py-2 min-h-10 cursor-pointer text-muted">Действия</summary>
                      <button
                        type="button"
                        disabled={isRebooting}
                        aria-label={`Перезагрузить сервер ${s.name}`}
                        title="Перезагрузить ОС сервера"
                        onClick={() => void handleRebootServer(s)}
                        className="inline-flex items-center justify-center min-h-10 gap-2 px-2 rounded-lg text-warn whitespace-nowrap hover:bg-warn-soft transition btn-press disabled:opacity-50"
                      >
                        <Power size={14} /> {isRebooting ? 'Перезагрузка…' : 'Перезагрузить ОС'}
                      </button>
                    </details>
                  )}
                  <button
                    type="button"
                    disabled={bulkBusy}
                    data-guest-ok
                    onClick={() => (bulkMode ? toggleSelect(s.id) : onSelectServer(s.id))}
                    className="inline-flex items-center gap-1 text-muted hover:text-ink group-hover:text-ink transition px-1.5 min-h-10 rounded-lg"
                  >
                    <span>{bulkMode ? (isSelected ? 'Выбрано' : 'Выбрать сервер') : 'Открыть'}</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </div>
            {!bulkMode && agentCard(s)}
            </div>
            );
          })}
        </div>
        ) : total > 0 ? (
          <div className="bg-card border border-line rounded-2xl p-8 text-center space-y-3">
            <p className="text-sm text-ink">Ничего не найдено</p>
            <p className="text-xs text-muted">Измените поисковый запрос или выберите другой статус.</p>
            <button
              type="button"
              data-guest-ok onClick={resetServerFilters}
              className="px-4 py-2 rounded-lg bg-soft hover:bg-soft-2 border border-line text-xs font-medium text-ink transition"
            >
              Сбросить фильтр
            </button>
          </div>
        ) : !inventory.loading && props.inventoryEnabled && <button className="control-field" onClick={props.onAddServer}>Добавить первый сервер</button>}

        <ProbesCard readOnly={props.readOnly || props.operator} onChanged={props.onServerChanged} />
        {metricsCompareOpen && canCompareMetrics && (
          <ServerMetricsCompareModal servers={localServers} onClose={() => setMetricsCompareOpen(false)} />
        )}
      </div>
    );
  }

  // ===== Режимы визуализации: Карта / Глобус / Город =====
  return (
    <div className="space-y-3">
      {outage}
      {mobileSubtabs}
      <div className="flex items-center justify-between gap-3 flex-wrap">
        {toggle}
        {compareButton}
      </div>
      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_420px] gap-4 items-start">
        {mode === 'city' ? (
          <Suspense fallback={<p className="rounded-2xl border border-line bg-card p-5 text-xs text-muted">Загружается город…</p>}>
            <TopologyCity
              servers={servers}
              bridges={bridges}
              subscribers={subscribers}
              selected={valid}
              onSelect={selectOnMap}
              onOpenMap={() => changeMode('map')}
            />
          </Suspense>
        ) : mode === 'globe' ? (
          <Suspense fallback={<p className="rounded-2xl border border-line bg-card p-5 text-xs text-muted">Загружается глобус…</p>}>
            <TopologyGlobe servers={servers} bridges={bridges} subscribers={subscribers} selected={valid} onSelect={selectOnMap} />
          </Suspense>
        ) : (
          <TopologyMap
            servers={servers}
            bridges={bridges}
            subscribers={subscribers}
            selected={valid}
            onSelect={selectOnMap}
            className="h-[58dvh] min-h-[380px] lg:h-[calc(100dvh-8.5rem)] lg:min-h-[520px] rounded-2xl border border-line bg-paper"
          />
        )}

        <div
          ref={inspectorRef}
          className="lg:h-[calc(100dvh-8.5rem)] lg:min-h-[520px] lg:overflow-y-auto rounded-2xl border border-line bg-card p-5 space-y-4 scroll-mt-20"
          aria-live="polite"
          data-testid="inspector"
        >
          {valid?.kind === 'server' && mapSelectedServer ? (
            <>
              <div className="flex items-center justify-between gap-2 pb-2 border-b border-line">
                <button
                  type="button"
                  data-guest-ok
                  onClick={() => onSelectServer(mapSelectedServer.id)}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-ink hover:underline"
                >
                  <span>Открыть страницу сервера</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  data-guest-ok
                  onClick={() => setSelection(null)}
                  className="text-xs text-faint hover:text-ink transition shrink-0"
                  data-key={nodeKey(valid.kind, valid.id)}
                >
                  ← Сводка
                </button>
              </div>
              <NodeDetails
                key={mapSelectedServer.id}
                server={mapSelectedServer}
                canManageServer={!props.operator && !props.readOnly}
                canReboot={!props.readOnly && !props.operator}
                canSyncServer={props.operator}
                canEditTags={props.operator}
                onInstallServer={props.onInstallServer}
                onEditParams={props.onEditParams}
                onServerDeleted={(id) => {
                  setSelection(null);
                  props.onServerDeleted(id);
                }}
                onEditServer={props.onEditServer}
                onServerChanged={changed}
              />
              {agentCard(mapSelectedServer)}
            </>
          ) : valid?.kind === 'bridge' ? (
            <BridgeInspector bridge={bridges.find((b) => b.id === valid.id)!} servers={servers} onOpenBridges={props.onOpenBridges} />
          ) : valid?.kind === 'country' ? (
            <CountryInspector code={String(valid.id)} servers={servers} bridges={bridges} subscribers={subscribers} />
          ) : (
            <>
              <NetworkOverview servers={servers} bridges={bridges} onSelect={selectOnMap} />
              <ProbesCard readOnly={props.readOnly || props.operator} onChanged={props.onServerChanged} />
            </>
          )}
          {valid && valid.kind !== 'server' && (
            <button
              type="button"
              data-guest-ok
              onClick={() => setSelection(null)}
              className="text-xs text-muted hover:text-ink transition"
              data-key={nodeKey(valid.kind, valid.id)}
            >
              ← К сводке сети
            </button>
          )}
        </div>
      </div>
      {metricsCompareOpen && canCompareMetrics && (
        <ServerMetricsCompareModal servers={localServers} onClose={() => setMetricsCompareOpen(false)} />
      )}
    </div>
  );
};
