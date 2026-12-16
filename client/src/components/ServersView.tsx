import React, { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { Building2, Globe2, Map as MapIcon, LayoutGrid, ArrowRight, ArrowLeft, Search, RefreshCw, CheckSquare, Square, Tag, RotateCw, Star, BarChart2 } from 'lucide-react';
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
import { SERVER_INDICATOR_DOT, SERVER_INDICATOR_LABEL, serverIndicator, serverReachable } from '../serverHealth';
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

const compareServerNames = (a: Server, b: Server): number =>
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
  return 'bg-ink/75';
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
        className={`h-full rounded-full transition-all ${barTone(percent)}`}
        style={{ width: `${Math.min(100, Math.max(0, percent ?? 0))}%` }}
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
  const { servers, bridges, subscribers, selectedServerId, onSelectServer, onServerChanged } = props;
  const { bulkMode, setBulkMode, selectedIds, setSelectedIds, bulkTag, setBulkTag, bulkBusy, bulkReport, setBulkReport, toggleSelect, runBulk, retryBulkFailures } = useBulkServers(onServerChanged);
  const [mode, setMode] = useState<ViewMode>(readMode);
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
            ? 'bg-soft-2 border-line text-ink'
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
                ? 'bg-soft-2 border-line text-ink font-medium'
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
                canManageServer={!props.operator}
                canReboot={!props.readOnly && !props.operator}
                canSyncServer={props.operator}
                canEditTags={props.operator}
                onServerDeleted={(id) => {
                  onSelectServer(null);
                  props.onServerDeleted(id);
                }}
                onEditServer={props.onEditServer}
                onServerChanged={props.onServerChanged}
              />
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
      requestAnimationFrame(() => inspectorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    }
  };

  const mapSelectedServer = valid?.kind === 'server' ? servers.find((s) => s.id === valid.id) ?? null : null;

  const toggle = (
    <div className="inline-flex rounded-lg bg-card border border-line p-0.5 overflow-x-auto max-w-full" role="group" aria-label="Режим раздела" data-guest-ok>
      {(
        [
          ['overview', 'Обзор', LayoutGrid],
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
          className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition shrink-0 ${
            mode === id ? 'bg-soft-2 text-ink' : 'text-muted hover:text-ink'
          }`}
        >
          <Icon className="w-3.5 h-3.5" />
          {label}
        </button>
      ))}
    </div>
  );

  // Сводные метрики для обзора
  const onlineCount = servers.filter(serverReachable).length;
  const offlineCount = servers.filter((s) => serverIndicator(s) === 'bad').length;
  const cpuValues = servers.map((s) => s.metrics?.cpu_percent).filter((v): v is number => v !== null && v !== undefined);
  const avgCpu = cpuValues.length > 0 ? Math.round(cpuValues.reduce((a, b) => a + b, 0) / cpuValues.length) : null;
  const ramValues = servers.map((s) => s.metrics?.ram_percent).filter((v): v is number => v !== null && v !== undefined);
  const avgRam = ramValues.length > 0 ? Math.round(ramValues.reduce((a, b) => a + b, 0) / ramValues.length) : null;
  const maxDiskServer = servers.reduce<Server | null>((best, s) => {
    const pct = s.metrics?.disk_percent;
    if (pct === null || pct === undefined) return best;
    const bestPct = best?.metrics?.disk_percent ?? -1;
    return pct > bestPct ? s : best;
  }, null);

  const normalizedServerQuery = serverQuery.trim().toLowerCase();
  const matchesServerQuery = (server: Server): boolean => {
    if (!normalizedServerQuery) return true;
    const countryText = server.country ? `${server.country} ${countryName(server.country)}`.toLowerCase() : '';
    return [server.name, server.host, countryText].some((value) => value.toLowerCase().includes(normalizedServerQuery));
  };
  const attentionServer = (server: Server): boolean => ['warn', 'idle', 'installing'].includes(serverIndicator(server));
  const queryMatchedServers = servers.filter(s => (!onlyFavorites || favorites.includes(s.id)) && matchesServerQuery(s));
  const statusCounts: Record<ServerStatusFilter, number> = {
    all: queryMatchedServers.length,
    ok: queryMatchedServers.filter((s) => serverIndicator(s) === 'ok').length,
    attention: queryMatchedServers.filter(attentionServer).length,
    bad: queryMatchedServers.filter((s) => serverIndicator(s) === 'bad').length,
  };
  const visibleServers = queryMatchedServers.filter((server) => {
    if (tagFilter && !(server.tags ?? []).some((t) => t.toLowerCase() === tagFilter.toLowerCase())) return false;
    if (statusFilter === 'all') return true;
    if (statusFilter === 'ok') return serverIndicator(server) === 'ok';
    if (statusFilter === 'bad') return serverIndicator(server) === 'bad';
    return attentionServer(server);
  }).sort((a, b) => compareServers(a, b, serverSort));
  const resetServerFilters = () => {
    setOnlyFavorites(false);
    setServerQuery('');
    setStatusFilter('all');
    setTagFilter(null);
  };

  if (mode === 'overview') {
    return (
      <div className="space-y-5">
        {mobileSubtabs}

        <div className="flex items-center justify-between gap-3 flex-wrap">
          {toggle}
          <div className="flex items-center gap-2 flex-wrap">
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
                      className="h-full rounded-full bg-brand transition-all"
                      style={{ width: `${Math.round((bulkReport.processed / bulkReport.total) * 100)}%` }}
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

        {servers.length >= 2 && (
          <div className="bg-card border border-line rounded-2xl p-3 flex flex-col lg:flex-row lg:items-center gap-3">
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
            <div className="flex items-center gap-1.5 overflow-x-auto" role="group" aria-label="Фильтр серверов по статусу">
              {([
                ['all', 'Все'],
                ['ok', 'В сети'],
                ['attention', 'Внимание'],
                ['bad', 'Нет связи'],
              ] as const).map(([id, label]) => {
                const active = statusFilter === id;
                return (
                  <button
                    key={id}
                    type="button"
                    aria-label={label}
                    aria-pressed={active}
                    onClick={() => setStatusFilter(id)}
                    className={`shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs border transition ${
                      active ? 'bg-soft-2 border-line text-ink font-medium' : 'bg-paper border-line text-muted hover:text-ink'
                    }`}
                  >
                    <span>{label}</span>
                    <span aria-hidden="true" className="font-mono tabular-nums text-faint">{statusCounts[id]}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {((props.owner && servers.length > 0) || allTags.length > 0) && (
          <details className="text-sm text-muted" data-guest-ok>
            <summary className="cursor-pointer hover:text-brand py-2">
              {props.owner ? 'Избранное и фильтры' : 'Теги'}
              {onlyFavorites && ' · Избранное'}{tagFilter && ` · ${tagFilter}`}
            </summary>
            <div className="space-y-3 py-2">
              {props.owner && <div className="flex flex-wrap items-center gap-2 text-xs">
                <button data-guest-ok aria-pressed={onlyFavorites} onClick={() => setOnlyFavorites(!onlyFavorites)}
                  className={`inline-flex gap-2 items-center min-h-10 rounded-lg border border-line px-3 ${onlyFavorites ? 'text-warn bg-warn-soft' : 'text-muted'}`}>
                  <Star size={15} /> Избранное · {servers.filter(s => favorites.includes(s.id)).length}
                </button>
                <button data-guest-ok className="min-h-10 px-3 text-muted hover:text-ink" onClick={() => {
                  const preset = { status: statusFilter, tag: tagFilter, favorites: onlyFavorites, sort: serverSort };
                  setPresets(list => [preset, ...list.filter(p => JSON.stringify(p) !== JSON.stringify(preset))].slice(0, 8));
                }}>Сохранить фильтры и сортировку</button>
                {presets.map((p, i) => <span key={i} className="inline-flex bg-card border border-line rounded-lg">
                  <button data-guest-ok className="px-3 min-h-10 break-all" onClick={() => {
                    setServerQuery(''); setStatusFilter(p.status); setTagFilter(p.tag); setOnlyFavorites(p.favorites); changeSort(p.sort);
                  }}>{[p.favorites && 'Избранное', p.tag, { all: 'Все', ok: 'В сети', attention: 'Внимание', bad: 'Нет связи' }[p.status],
                    { name: 'имя', status: 'статус', cpu: 'ЦП', disk: 'диск' }[p.sort]].filter(Boolean).join(' · ')}</button>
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
                      tagFilter === null ? 'bg-soft-2 border-line text-ink font-medium' : 'bg-paper border-line text-muted hover:text-ink'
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
                          active ? 'bg-soft-2 border-line text-ink font-medium' : 'bg-paper border-line text-muted hover:text-ink'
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

        {/* Компактная сводка */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="bg-card border border-line rounded-2xl px-4 py-3">
            <div className="text-xs text-faint">Серверы в сети</div>
            <div className="flex items-baseline justify-between gap-2 mt-1">
              <span className="text-lg font-semibold font-mono text-ink">{onlineCount}/{servers.length}</span>
              <span className={`text-xs truncate ${offlineCount > 0 ? 'text-bad' : 'text-faint'}`}>
                {offlineCount > 0 ? `${offlineCount} сбой` : 'все в норме'}
              </span>
            </div>
          </div>
          <div className="bg-card border border-line rounded-2xl px-4 py-3">
            <div className="text-xs text-faint">Средний ЦП</div>
            <div className="flex items-baseline justify-between gap-2 mt-1">
              <span className={`text-lg font-semibold font-mono ${pctTone(avgCpu)}`}>
                {avgCpu !== null ? `${avgCpu}%` : '—'}
              </span>
              <span className="text-xs text-faint truncate">по активным</span>
            </div>
          </div>
          <div className="bg-card border border-line rounded-2xl px-4 py-3">
            <div className="text-xs text-faint">Средняя ОЗУ</div>
            <div className="flex items-baseline justify-between gap-2 mt-1">
              <span className={`text-lg font-semibold font-mono ${pctTone(avgRam)}`}>
                {avgRam !== null ? `${avgRam}%` : '—'}
              </span>
              <span className="text-xs text-faint truncate">по активным</span>
            </div>
          </div>
          <div className="bg-card border border-line rounded-2xl px-4 py-3">
            <div className="text-xs text-faint">Диск (макс.)</div>
            <div className="flex items-baseline justify-between gap-2 mt-1">
              <span className={`text-lg font-semibold font-mono ${pctTone(maxDiskServer?.metrics?.disk_percent)}`}>
                {maxDiskServer?.metrics?.disk_percent !== null && maxDiskServer?.metrics?.disk_percent !== undefined
                  ? `${Math.round(maxDiskServer.metrics.disk_percent)}%`
                  : '—'}
              </span>
              <span className="text-xs text-faint truncate">{maxDiskServer?.name ?? 'нет данных'}</span>
            </div>
          </div>
        </div>

        {!props.readOnly && !props.operator && <PluginWidgetsRow />}

        {/* Карточки серверов */}
        {visibleServers.length > 0 ? (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4" role="list" aria-label="Список серверов">
          {visibleServers.map((s) => {
            const isSelected = bulkMode && selectedIds.includes(s.id);
            const isRebooting = Boolean(rebootingIds[s.id]);
            const canReboot = !props.readOnly && !props.operator && !bulkMode && s.remote_panel_id === null && s.status !== 'installing';
            return (
            <div
              key={s.id}
              role="listitem"
              aria-label={`Сервер ${s.name}: ${statusLabel(s)}`}
              className={`group flex flex-col bg-card border rounded-2xl transition ${
                isSelected ? 'border-brand bg-soft/30' : 'border-line hover:border-muted/50'
              }`}
            >
            <button
              type="button"
              aria-pressed={bulkMode ? isSelected : undefined}
              disabled={bulkBusy}
              aria-label={`Сервер ${s.name}: ${statusLabel(s)}`}
              data-guest-ok
              onClick={() => (bulkMode ? toggleSelect(s.id) : onSelectServer(s.id))}
              className="w-full flex-1 text-left p-4 pb-3 space-y-3.5 cursor-pointer rounded-t-2xl focus:outline-none focus-visible:ring-2 focus-visible:ring-brand/60"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    {bulkMode ? (
                      isSelected ? <CheckSquare className="w-4 h-4 text-ink shrink-0" /> : <Square className="w-4 h-4 text-faint shrink-0" />
                    ) : (
                      <span aria-hidden="true" title={statusLabel(s)} className={`w-2 h-2 rounded-full shrink-0 ${statusDot(s)}`} />
                    )}
                    <span className="text-sm font-semibold text-ink truncate">{s.name}</span>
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

              {s.remote_panel_id === null ? (
                <div className="grid grid-cols-3 gap-3">
                  <MiniBar label="ЦП" percent={s.metrics?.cpu_percent} />
                  <MiniBar label="ОЗУ" percent={s.metrics?.ram_percent} />
                  <MiniBar label="Диск" percent={s.metrics?.disk_percent} />
                </div>
              ) : (
                <div className="text-xs text-muted bg-paper border border-line rounded-lg px-3 py-2 truncate">
                  Нода партнёра · {s.remote_panel_name}
                </div>
              )}

              {cardError(s) && (
                <div className="text-xs text-bad truncate">{cardError(s)}</div>
              )}
            </button>

              <div className="mx-4 pb-3 pt-2.5 border-t border-line/70 flex items-center justify-between gap-2 text-xs">
                <div className="min-w-0 flex items-center gap-1.5 overflow-hidden">
                  {s.probes && s.probes.length > 0 ? (
                    <ProbeBadges probes={s.probes} showRtt />
                  ) : (
                    s.ssh_port != null && <span className="text-faint font-mono">SSH :{s.ssh_port}</span>
                  )}
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {props.owner && !bulkMode && <button data-guest-ok aria-label={`Избранное: ${s.name}`}
                    aria-pressed={favorites.includes(s.id)} className="grid place-items-center min-h-10 min-w-10 text-muted aria-pressed:text-warn"
                    onClick={() => setFavorites(ids => ids.includes(s.id) ? ids.filter(id => id !== s.id) : [...ids, s.id])}>
                    <Star size={16} fill={favorites.includes(s.id) ? 'currentColor' : 'none'} />
                  </button>}
                  {canReboot && (
                    <button
                      type="button"
                      disabled={isRebooting}
                      aria-label={`Перезагрузить сервер ${s.name}`}
                      title="Перезагрузить сервер"
                      onClick={() => void handleRebootServer(s)}
                      className="inline-flex items-center justify-center min-h-10 min-w-10 sm:min-h-7 sm:min-w-7 rounded-lg border border-line bg-paper text-muted hover:text-warn hover:bg-warn-soft transition btn-press disabled:opacity-50"
                    >
                      <RotateCw className={`w-3.5 h-3.5 ${isRebooting ? 'animate-spin' : ''}`} />
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={bulkBusy}
                    data-guest-ok
                    onClick={() => (bulkMode ? toggleSelect(s.id) : onSelectServer(s.id))}
                    className="inline-flex items-center gap-1 text-muted hover:text-ink group-hover:text-ink transition px-1.5 py-1 rounded-lg"
                  >
                    <span>{bulkMode ? (isSelected ? 'Выбрано' : 'Выбрать сервер') : 'Открыть'}</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </div>
            );
          })}
        </div>
        ) : servers.length > 0 ? (
          <div className="bg-card border border-line rounded-2xl p-8 text-center space-y-3">
            <p className="text-sm text-ink">Ничего не найдено</p>
            <p className="text-xs text-muted">Измените поисковый запрос или выберите другой статус.</p>
            <button
              type="button"
              onClick={resetServerFilters}
              className="px-4 py-2 rounded-lg bg-soft hover:bg-soft-2 border border-line text-xs font-medium text-ink transition"
            >
              Сбросить фильтр
            </button>
          </div>
        ) : null}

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
                canManageServer={!props.operator}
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
                onServerChanged={props.onServerChanged}
              />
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
