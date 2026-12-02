import React, { useEffect, useState } from 'react';
import { ArrowRight, Copy, Play, Puzzle, RefreshCw, Trash2 } from 'lucide-react';
import type { Bridge, CatalogPluginItem, Server, ServerPluginInstanceInfo, Subscriber } from '../types';
import { getPluginIcon, getPluginMenu, type PluginSectionId } from '../plugins/menu';
import { api, getToken } from '../api';
import { useFeedback } from './ui/feedback-context';
import { NodeUpdatesCard } from './NodeUpdatesCard';
import { NodeRustDesk } from './NodeRustDesk';
import { ProtocolBadge } from './ProtocolBadge';
import { AmneziaImportPanel } from './AmneziaImportPanel';
import { ModalShell } from './ui/Modal';

const SubscribersList = React.lazy(() => import('./SubscribersList').then((m) => ({ default: m.SubscribersList })));
const SubscriptionSettingsView = React.lazy(() => import('./SubscriptionSettingsView').then((m) => ({ default: m.SubscriptionSettingsView })));
const BridgesView = React.lazy(() => import('./BridgesView').then((m) => ({ default: m.BridgesView })));
const PartnersView = React.lazy(() => import('./PartnersView').then((m) => ({ default: m.PartnersView })));

export interface PluginWorkspaceViewProps {
  plugin: CatalogPluginItem;
  activeSection: PluginSectionId;
  readOnly?: boolean;
  servers: Server[];
  bridges: Bridge[];
  subscribers: Subscriber[];
  publicUrl: string | null;
  subscriptionBase: string | null;
  onSelectSection: (section: PluginSectionId) => void;
  onOpenCatalog: () => void;
  onOpenServer: (serverId: number) => void;
  onInstallServer?: (server: Server) => void;
  onEditParams?: (server: Server) => void;
  onSubscriptionUrlChange: (url: string | null) => void;
  onChanged: () => void;
  onAddSubscriber: () => void;
  onEditSubscriber: (sub: Subscriber) => void;
  onShowSubscription: (sub: Subscriber) => void;
  onSubscriberUpdated: (sub: Subscriber) => void;
  onSubscriberDeleted: (id: number) => void;
}

const DOCKER_STATUS: Record<ServerPluginInstanceInfo['status'], { text: string; cls: string }> = {
  not_installed: { text: 'Не установлен', cls: 'text-faint bg-soft' },
  running: { text: 'Работает', cls: 'text-ok bg-ok-soft' },
  stopped: { text: 'Остановлен', cls: 'text-warn bg-warn-soft' },
  missing: { text: 'Контейнер не найден', cls: 'text-warn bg-warn-soft' },
  error: { text: 'Ошибка', cls: 'text-bad bg-bad-soft' },
};

const DockerPluginInstances: React.FC<{
  plugin: CatalogPluginItem;
  servers: Server[];
  readOnly: boolean;
  onOpenServer: (id: number) => void;
}> = ({ plugin, servers, readOnly, onOpenServer }) => {
  const { toast, confirm } = useFeedback();
  const localServers = servers.filter((s) => s.remote_panel_id === null);
  const [instances, setInstances] = useState<Record<number, ServerPluginInstanceInfo>>({});
  const [loading, setLoading] = useState(true);
  const [busyServerId, setBusyServerId] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    if (localServers.length === 0) {
      setLoading(false);
      return;
    }
    setLoading(true);
    Promise.all(
      localServers.map(async (s) => {
        try {
          const list = await api.getServerPlugins(s.id);
          const match = list.find((item) => item.plugin_id === plugin.id);
          return match ? ([s.id, match] as const) : null;
        } catch {
          return null;
        }
      }),
    ).then((entries) => {
      if (cancelled) return;
      const next: Record<number, ServerPluginInstanceInfo> = {};
      for (const entry of entries) {
        if (entry) next[entry[0]] = entry[1];
      }
      setInstances(next);
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plugin.id, localServers.map((s) => s.id).join(',')]);

  const handleInstall = async (server: Server) => {
    setBusyServerId(server.id);
    try {
      const updated = await api.installServerPlugin(server.id, plugin.id);
      setInstances((prev) => ({ ...prev, [server.id]: updated }));
      toast(`«${plugin.name}» запущен на «${server.name}»`, 'success');
    } catch (err: any) {
      toast(err.message, 'error');
    } finally {
      setBusyServerId(null);
    }
  };

  const handleCheck = async (server: Server) => {
    setBusyServerId(server.id);
    try {
      const updated = await api.checkServerPlugin(server.id, plugin.id);
      setInstances((prev) => ({ ...prev, [server.id]: updated }));
    } catch (err: any) {
      toast(err.message, 'error');
    } finally {
      setBusyServerId(null);
    }
  };

  const handleRemove = async (server: Server, item: ServerPluginInstanceInfo) => {
    const ok = await confirm({
      title: `Удалить «${plugin.name}» с «${server.name}»?`,
      message: `Контейнер ${item.container_name} будет остановлен и удалён с ноды.`,
      danger: true,
      confirmLabel: 'Удалить',
    });
    if (!ok) return;
    setBusyServerId(server.id);
    try {
      await api.removeServerPlugin(server.id, plugin.id);
      setInstances((prev) => ({
        ...prev,
        [server.id]: { ...item, status: 'not_installed', last_error: null, outputs: [] },
      }));
      toast(`«${plugin.name}» удалён с «${server.name}»`, 'success');
    } catch (err: any) {
      toast(err.message, 'error');
    } finally {
      setBusyServerId(null);
    }
  };

  const copy = (value: string, label: string) => {
    navigator.clipboard?.writeText(value).then(
      () => toast(`Скопировано: ${label}`, 'success'),
      () => toast('Не удалось скопировать', 'error'),
    );
  };

  return (
    <div className="space-y-4">
      {plugin.docker && (
        <div className="bg-card border border-line rounded-2xl p-4 grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
          <div className="bg-paper border border-line rounded-xl px-3 py-2">
            <div className="text-faint">Docker-образ</div>
            <div className="font-mono text-ink mt-0.5 break-all">{plugin.docker.image}</div>
          </div>
          <div className="bg-paper border border-line rounded-xl px-3 py-2">
            <div className="text-faint">Порты</div>
            <div className="font-mono text-ink mt-0.5">
              {plugin.docker.ports?.length
                ? plugin.docker.ports.map((p) => `${p.host}/${p.protocol ?? 'tcp'}`).join(', ')
                : plugin.docker.network_mode === 'host'
                  ? 'host network'
                  : '—'}
            </div>
          </div>
        </div>
      )}

      {loading ? (
        <div className="bg-card border border-line rounded-2xl p-8 text-center text-xs text-faint">
          Загрузка состояния на серверах…
        </div>
      ) : localServers.length === 0 ? (
        <div className="bg-card border border-line rounded-2xl p-8 text-center text-xs text-muted">
          Нет подключённых серверов. Добавьте сервер в разделе «Серверы», чтобы развернуть на нём «{plugin.name}».
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {localServers.map((s) => {
            const item = instances[s.id];
            const status = item ? DOCKER_STATUS[item.status] : DOCKER_STATUS.not_installed;
            const isBusy = busyServerId === s.id;
            return (
              <div key={s.id} className="bg-card border border-line rounded-2xl p-4 space-y-3 text-xs">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <button
                        type="button"
                        data-guest-ok
                        onClick={() => onOpenServer(s.id)}
                        className="text-sm font-semibold text-ink hover:underline truncate"
                      >
                        {s.name}
                      </button>
                      <span className={`px-2 py-0.5 rounded-full text-xs ${status.cls}`}>{status.text}</span>
                    </div>
                    <div className="font-mono text-faint mt-0.5 truncate">{s.host}</div>
                  </div>
                  {!readOnly && (
                    <div className="flex items-center gap-1.5 shrink-0">
                      {!item || item.status === 'not_installed' ? (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleInstall(s)}
                          className="inline-flex items-center gap-1 bg-brand text-on-accent font-semibold px-3 py-1.5 rounded-lg btn-press disabled:opacity-50"
                        >
                          <Play className="w-3 h-3 fill-current" />
                          <span>{isBusy ? 'Запуск…' : 'Установить'}</span>
                        </button>
                      ) : (
                        <>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleCheck(s)}
                            title="Проверить статус"
                            className="p-1.5 bg-soft hover:bg-soft-2 border border-line rounded-lg text-muted hover:text-ink transition disabled:opacity-50"
                          >
                            <RefreshCw className={`w-3.5 h-3.5 ${isBusy ? 'animate-spin' : ''}`} />
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleRemove(s, item)}
                            title="Удалить с сервера"
                            className="p-1.5 bg-soft hover:bg-bad-soft border border-line rounded-lg text-muted hover:text-bad transition disabled:opacity-50"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </>
                      )}
                    </div>
                  )}
                </div>

                {item?.last_error && <p className="text-bad break-all">{item.last_error}</p>}

                {item && item.outputs.length > 0 && (
                  <div className="space-y-1.5 pt-2 border-t border-line/70">
                    {item.outputs.map((out) => (
                      <div key={out.label} className="flex items-center justify-between gap-2 bg-paper border border-line rounded-lg px-2.5 py-1.5">
                        <div className="min-w-0">
                          <span className="text-faint mr-2">{out.label}:</span>
                          <span className="font-mono text-ink break-all">{out.value}</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => copy(out.value, out.label)}
                          aria-label={`Скопировать ${out.label}`}
                          className="p-1 text-muted hover:text-ink shrink-0"
                        >
                          <Copy className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

/**
 * Монтирует внешний клиентский ESM-бандл плагина (`/plugin-assets/<id>/client.mjs`),
 * скачанный панелью из официального репозитория и проверенный по SHA-256.
 */
const ExternalPluginMount: React.FC<{
  plugin: CatalogPluginItem;
  servers: Server[];
  readOnly: boolean;
  onOpenServer: (id: number) => void;
  onChanged: () => void;
}> = ({ plugin, servers, readOnly, onOpenServer, onChanged }) => {
  const hostRef = React.useRef<HTMLDivElement>(null);
  const { toast, confirm, alert } = useFeedback();
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  // Свежие значения — через ref: обновление данных панели (servers, колбэки) не должно перемонтировать плагин
  const serversRef = React.useRef(servers);
  const toastRef = React.useRef(toast);
  const confirmRef = React.useRef(confirm);
  const alertRef = React.useRef(alert);
  const onOpenServerRef = React.useRef(onOpenServer);
  const onChangedRef = React.useRef(onChanged);
  useEffect(() => {
    serversRef.current = servers;
    toastRef.current = toast;
    confirmRef.current = confirm;
    alertRef.current = alert;
    onOpenServerRef.current = onOpenServer;
    onChangedRef.current = onChanged;
  });

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    let disposed = false;
    let unmount: (() => void) | undefined;
    setLoading(true);
    setError(null);

    const version = encodeURIComponent(plugin.installed_version || plugin.version);
    const url = `/plugin-assets/${encodeURIComponent(plugin.id)}/client.mjs?v=${version}`;

    import(/* @vite-ignore */ url)
      .then((mod: { mount?: (container: HTMLElement, ctx: Record<string, unknown>) => (() => void) | void }) => {
        if (disposed || !hostRef.current) return;
        if (typeof mod.mount !== 'function') {
          throw new Error('Клиентский модуль плагина не экспортирует функцию mount(container, ctx)');
        }
        const apiFetch = async (path: string, init: RequestInit = {}) => {
          const token = getToken();
          const headers = new Headers(init.headers);
          if (token) headers.set('Authorization', `Bearer ${token}`);
          if (init.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
          const res = await fetch(path, { ...init, headers });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error((data as { error?: string }).error || `HTTP ${res.status}`);
          return data;
        };
        const cleanup = mod.mount(hostRef.current, {
          pluginId: plugin.id,
          version: plugin.installed_version || plugin.version,
          apiBase: `/api/p/${encodeURIComponent(plugin.id)}`,
          apiFetch,
          servers: serversRef.current,
          getServers: () => serversRef.current,
          readOnly,
          toast: (...args: unknown[]) => (toastRef.current as (...a: unknown[]) => void)(...args),
          confirm: (...args: unknown[]) => (confirmRef.current as (...a: unknown[]) => unknown)(...args),
          alert: (...args: unknown[]) => (alertRef.current as (...a: unknown[]) => unknown)(...args),
          onOpenServer: (id: number) => onOpenServerRef.current(id),
          onChanged: () => onChangedRef.current(),
        });
        if (typeof cleanup === 'function') unmount = cleanup;
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (disposed) return;
        setError(err instanceof Error ? err.message : 'Не удалось загрузить модуль плагина');
        setLoading(false);
      });

    return () => {
      disposed = true;
      try {
        unmount?.();
      } catch {
        // ошибка очистки не должна ронять интерфейс
      }
      if (el) el.innerHTML = '';
    };
  }, [plugin.id, plugin.installed_version, plugin.version, readOnly]);

  return (
    <div className="space-y-3">
      {loading && (
        <div className="bg-card border border-line rounded-2xl p-8 text-center text-xs text-faint">
          Загрузка модуля плагина «{plugin.name}»…
        </div>
      )}
      {error && (
        <div className="bg-bad-soft border border-line rounded-2xl p-4 text-xs text-bad">
          Ошибка загрузки модуля плагина: {error}
        </div>
      )}
      <div ref={hostRef} />
    </div>
  );
};

export const PluginWorkspaceView: React.FC<PluginWorkspaceViewProps> = ({
  plugin,
  activeSection,
  readOnly = false,
  servers,
  bridges,
  subscribers,
  publicUrl,
  subscriptionBase,
  onSelectSection,
  onOpenCatalog,
  onOpenServer,
  onInstallServer,
  onEditParams,
  onSubscriptionUrlChange,
  onChanged,
  onAddSubscriber,
  onEditSubscriber,
  onShowSubscription,
  onSubscriberUpdated,
  onSubscriberDeleted,
}) => {
  const { toast } = useFeedback();
  const [amneziaImportOpen, setAmneziaImportOpen] = useState(false);
  const [busyNodeId, setBusyNodeId] = useState<number | null>(null);

  const menu = getPluginMenu(plugin, readOnly);
  const currentSection = menu.some((m) => m.id === activeSection) ? activeSection : (menu[0]?.id ?? 'instances');

  const vlessServers = servers.filter((s) => s.protocol === 'vless' && s.status !== 'uninstalled');
  const awgServers = servers.filter((s) => s.protocol !== 'vless' && s.status !== 'uninstalled');
  const uninstalledLocalServers = servers.filter((s) => s.remote_panel_id === null && s.status === 'uninstalled');
  const localServers = servers.filter((s) => s.remote_panel_id === null);

  const handleInstallVlessOn = async (s: Server) => {
    setBusyNodeId(s.id);
    try {
      const updated = s.protocol === 'vless'
        ? s
        : await api.updateServer(s.id, { protocol: 'vless', awg_port: 443 });
      onChanged();
      onInstallServer?.(updated);
    } catch (err: any) {
      toast(err.message, 'error');
    } finally {
      setBusyNodeId(null);
    }
  };

  // Нода добавлена как VLESS, но ещё не развёрнута: перед установкой/сканированием AWG протокол переключается в панели
  const switchToAwgIfVless = async (s: Server): Promise<Server> => {
    if (s.protocol !== 'vless') return s;
    const updated = await api.updateServer(s.id, { protocol: 'awg' });
    onChanged();
    return updated;
  };

  const handleInstallAwgOn = async (s: Server) => {
    setBusyNodeId(s.id);
    try {
      const updated = await switchToAwgIfVless(s);
      onInstallServer?.(updated);
    } catch (err: any) {
      toast(err.message, 'error');
    } finally {
      setBusyNodeId(null);
    }
  };

  const handleScanAwg = async (s: Server) => {
    setBusyNodeId(s.id);
    try {
      const target = await switchToAwgIfVless(s);
      const scan = await api.scanServer(target.id);
      toast(scan.found ? scan.message : 'Существующий контейнер AmneziaWG не найден — можно установить новый.', scan.found ? 'success' : 'info');
      onChanged();
    } catch (err: any) {
      toast(err.message, 'error');
    } finally {
      setBusyNodeId(null);
    }
  };

  const badgeFor = (id: PluginSectionId): number | null => {
    if (id === 'subscribers' && subscribers.length > 0) return subscribers.length;
    if (id === 'bridges' && bridges.length > 0) return bridges.length;
    if (id === 'nodes') {
      const count = plugin.id === 'vless-reality' ? vlessServers.length : awgServers.length;
      return count > 0 ? count : null;
    }
    return null;
  };

  return (
    <div className="space-y-5">
      {/* Заголовок и собственное меню плагина */}
      <div className="bg-card border border-line rounded-2xl p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-soft border border-line flex items-center justify-center shrink-0">
              {React.createElement(getPluginIcon(plugin), { className: 'w-4 h-4 text-ink' })}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-base font-semibold text-ink tracking-tight">{plugin.name}</h2>
                <span className="text-xs font-mono px-2 py-0.5 rounded bg-soft text-muted">
                  v{plugin.installed_version || plugin.version}
                </span>
              </div>
              <p className="text-xs text-muted mt-0.5">{plugin.short_description}</p>
            </div>
          </div>

          <button
            type="button"
            data-guest-ok
            onClick={onOpenCatalog}
            className="inline-flex items-center gap-1.5 text-xs text-muted hover:text-ink bg-paper hover:bg-soft border border-line rounded-lg px-3 py-1.5 transition shrink-0"
          >
            <Puzzle className="w-3.5 h-3.5" />
            <span>О плагине</span>
          </button>
        </div>

        {menu.length > 1 && (
          <nav
            aria-label={`Меню плагина ${plugin.name}`}
            data-guest-ok
            className="flex items-center gap-1.5 overflow-x-auto pt-3 border-t border-line -mx-1 px-1"
          >
            {menu.map(({ id, label, icon: Icon }) => {
              const active = currentSection === id;
              const badge = badgeFor(id);
              return (
                <button
                  key={id}
                  type="button"
                  data-guest-ok
                  onClick={() => onSelectSection(id)}
                  aria-current={active ? 'page' : undefined}
                  className={`shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs transition ${
                    active
                      ? 'bg-soft-2 text-ink font-medium border border-line'
                      : 'text-muted hover:text-ink hover:bg-soft/60 border border-transparent'
                  }`}
                >
                  <Icon className={`w-3.5 h-3.5 ${active ? 'text-ink' : 'text-faint'}`} />
                  <span>{label}</span>
                  {badge !== null && <span className="font-mono text-faint ml-0.5">{badge}</span>}
                </button>
              );
            })}
          </nav>
        )}
      </div>

      {/* Содержимое выбранной функции плагина */}
      <React.Suspense fallback={<div className="py-16 text-center text-xs text-faint">Загрузка раздела…</div>}>
        {plugin.has_client_bundle ? (
          <ExternalPluginMount
            plugin={plugin}
            servers={servers}
            readOnly={readOnly}
            onOpenServer={onOpenServer}
            onChanged={onChanged}
          />
        ) : currentSection === 'subscribers' ? (
          <SubscribersList
            subscribers={subscribers}
            onAddSubscriber={onAddSubscriber}
            onEditSubscriber={onEditSubscriber}
            onShowSubscription={onShowSubscription}
            onSubscriberUpdated={onSubscriberUpdated}
            onSubscriberDeleted={onSubscriberDeleted}
          />
        ) : currentSection === 'subscription' ? (
          <SubscriptionSettingsView subscribers={subscribers} publicUrl={subscriptionBase} />
        ) : currentSection === 'bridges' ? (
          <BridgesView servers={servers} onSubscriptionUrlChange={onSubscriptionUrlChange} />
        ) : currentSection === 'partners' ? (
          <PartnersView servers={servers} publicUrl={publicUrl} onChanged={onChanged} />
        ) : currentSection === 'updates' ? (
          <NodeUpdatesCard onChanged={onChanged} />
        ) : currentSection === 'nodes' && plugin.id === 'amneziawg' ? (
          <div className="space-y-4">
            {!readOnly && (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-muted">
                  Устанавливайте AmneziaWG на добавленные в панель серверы или импортируйте готовый сервер из AmneziaVPN.
                </p>
                <button
                  type="button"
                  onClick={() => setAmneziaImportOpen(true)}
                  className="inline-flex items-center gap-1.5 bg-soft hover:bg-soft-2 border border-line text-ink text-xs font-medium px-3 py-1.5 rounded-lg transition"
                >
                  Импорт из AmneziaVPN (vpn://)
                </button>
              </div>
            )}

            {awgServers.length === 0 && uninstalledLocalServers.length === 0 ? (
              <div className="bg-card border border-line rounded-2xl p-8 text-center text-xs text-muted">
                Нет доступных серверов. Добавьте сервер в разделе «Серверы», затем установите на него AmneziaWG здесь.
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4" role="list" aria-label="Ноды AmneziaWG">
                {awgServers.map((s) => (
                  <div key={s.id} role="listitem" className="bg-card border border-line rounded-2xl p-4 space-y-3 text-xs">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <button type="button" data-guest-ok onClick={() => onOpenServer(s.id)} className="text-sm font-semibold text-ink hover:underline truncate block">
                          {s.name}
                        </button>
                        <div className="font-mono text-faint mt-0.5 truncate">{s.host}:{s.awg_port}/udp</div>
                      </div>
                      <ProtocolBadge protocol={s.protocol} />
                    </div>
                    <div className="flex items-center justify-between gap-2 pt-2 border-t border-line/70">
                      <span className="text-faint font-mono">{s.active_client_count || 0} активн.</span>
                      <div className="flex items-center gap-2">
                        {!readOnly && onEditParams && (
                          <button type="button" onClick={() => onEditParams(s)} className="text-muted hover:text-ink transition">
                            Параметры
                          </button>
                        )}
                        <button type="button" data-guest-ok onClick={() => onOpenServer(s.id)} className="inline-flex items-center gap-1 text-muted hover:text-ink transition">
                          <span>Открыть</span>
                          <ArrowRight className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                ))}

                {!readOnly && uninstalledLocalServers.map((s) => (
                  <div key={s.id} role="listitem" className="bg-card border border-line border-dashed rounded-2xl p-4 space-y-3 text-xs">
                    <div className="min-w-0">
                      <div className="flex items-center justify-between gap-2">
                        <button type="button" data-guest-ok onClick={() => onOpenServer(s.id)} className="text-sm font-semibold text-ink hover:underline truncate">
                          {s.name}
                        </button>
                        <span className="px-2 py-0.5 rounded-full bg-soft text-faint shrink-0">Без протокола</span>
                      </div>
                      <div className="font-mono text-faint mt-0.5 truncate">{s.host}</div>
                    </div>
                    <div className="flex items-center gap-2 pt-2 border-t border-line/70">
                      <button
                        type="button"
                        disabled={busyNodeId === s.id}
                        onClick={() => void handleInstallAwgOn(s)}
                        className="inline-flex items-center gap-1 bg-brand text-on-accent font-semibold px-3 py-1.5 rounded-lg btn-press disabled:opacity-50"
                      >
                        <Play className="w-3 h-3 fill-current" />
                        <span>{busyNodeId === s.id ? 'Подготовка…' : 'Установить AmneziaWG'}</span>
                      </button>
                      <button
                        type="button"
                        disabled={busyNodeId === s.id}
                        onClick={() => void handleScanAwg(s)}
                        className="bg-soft hover:bg-soft-2 border border-line text-muted hover:text-ink px-2.5 py-1.5 rounded-lg transition disabled:opacity-50"
                      >
                        Сканировать
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {amneziaImportOpen && (
              <ModalShell label="Импорт из AmneziaVPN" onClose={() => setAmneziaImportOpen(false)}>
                <div className="bg-card border border-line rounded-2xl w-full max-w-lg shadow-pop overflow-hidden">
                  <AmneziaImportPanel onImported={() => onChanged()} onClose={() => setAmneziaImportOpen(false)} />
                </div>
              </ModalShell>
            )}
          </div>
        ) : currentSection === 'nodes' && plugin.id === 'vless-reality' ? (
          vlessServers.length === 0 && uninstalledLocalServers.length === 0 ? (
            <div className="bg-card border border-line rounded-2xl p-8 text-center text-xs text-muted">
              Нет доступных серверов. Добавьте сервер в разделе «Серверы», затем установите на него VLESS Reality здесь.
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4" role="list" aria-label="Ноды VLESS">
              {vlessServers.map((s) => (
                <div key={s.id} role="listitem" className="bg-card border border-line rounded-2xl p-4 space-y-3 text-xs">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <button type="button" data-guest-ok onClick={() => onOpenServer(s.id)} className="text-sm font-semibold text-ink hover:underline truncate block">
                        {s.name}
                      </button>
                      <div className="text-xs font-mono text-faint mt-0.5 truncate">{s.host}:{s.awg_port}/tcp</div>
                    </div>
                    <ProtocolBadge protocol={s.protocol} />
                  </div>
                  <div className="text-xs text-muted space-y-1">
                    {s.reality_sni && (
                      <div className="truncate">
                        SNI: <span className="font-mono text-ink">{s.reality_sni}</span>
                      </div>
                    )}
                    {s.cdn_enabled && s.cdn_domain && (
                      <div className="truncate">
                        CDN: <span className="font-mono text-info">{s.cdn_domain}</span>
                      </div>
                    )}
                  </div>
                  <div className="pt-2 border-t border-line/70 flex items-center justify-between text-xs">
                    <span className="text-faint font-mono">{s.active_client_count || 0} активн.</span>
                    <div className="flex items-center gap-2">
                      {!readOnly && onEditParams && (
                        <button type="button" onClick={() => onEditParams(s)} className="text-muted hover:text-ink transition">
                          Параметры
                        </button>
                      )}
                      <button type="button" data-guest-ok onClick={() => onOpenServer(s.id)} className="inline-flex items-center gap-1 text-muted hover:text-ink transition">
                        <span>Открыть</span>
                        <ArrowRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              ))}

              {!readOnly && uninstalledLocalServers.map((s) => (
                <div key={s.id} role="listitem" className="bg-card border border-line border-dashed rounded-2xl p-4 space-y-3 text-xs">
                  <div className="min-w-0">
                    <div className="flex items-center justify-between gap-2">
                      <button type="button" data-guest-ok onClick={() => onOpenServer(s.id)} className="text-sm font-semibold text-ink hover:underline truncate">
                        {s.name}
                      </button>
                      <span className="px-2 py-0.5 rounded-full bg-soft text-faint shrink-0">Без протокола</span>
                    </div>
                    <div className="font-mono text-faint mt-0.5 truncate">{s.host}</div>
                  </div>
                  <div className="pt-2 border-t border-line/70">
                    <button
                      type="button"
                      disabled={busyNodeId === s.id}
                      onClick={() => void handleInstallVlessOn(s)}
                      className="inline-flex items-center gap-1 bg-brand text-on-accent font-semibold px-3 py-1.5 rounded-lg btn-press disabled:opacity-50"
                    >
                      <Play className="w-3 h-3 fill-current" />
                      <span>{busyNodeId === s.id ? 'Подготовка…' : 'Установить VLESS Reality'}</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )
        ) : plugin.id === 'rustdesk' ? (
          localServers.length === 0 ? (
            <div className="bg-card border border-line rounded-2xl p-8 text-center text-xs text-muted">
              Нет подключённых серверов. Добавьте сервер в разделе «Серверы», чтобы установить RustDesk Server.
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {localServers.map((s) => (
                <div key={s.id} className="bg-card border border-line rounded-2xl p-4 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      data-guest-ok
                      onClick={() => onOpenServer(s.id)}
                      className="text-sm font-semibold text-ink hover:underline truncate"
                    >
                      {s.name}
                    </button>
                    <span className="text-xs font-mono text-faint">{s.host}</span>
                  </div>
                  <NodeRustDesk server={s} readOnly={readOnly} onChanged={onChanged} />
                </div>
              ))}
            </div>
          )
        ) : plugin.kind === 'docker-service' ? (
          <DockerPluginInstances plugin={plugin} servers={servers} readOnly={readOnly} onOpenServer={onOpenServer} />
        ) : (
          <div className="bg-card border border-line rounded-2xl p-6 text-xs text-muted">
            У этого плагина нет дополнительных разделов интерфейса.
          </div>
        )}
      </React.Suspense>
    </div>
  );
};
