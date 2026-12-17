import React, { useEffect, useState } from 'react';
import { Copy, Download, Play, Puzzle, RefreshCw, RotateCcw, ScrollText, Trash2 } from 'lucide-react';
import type { Bridge, CatalogPluginItem, Server, ServerPluginInstanceInfo, Subscriber } from '../types';
import { getPluginIcon, getPluginMenu, type PluginSectionId } from '../plugins/menu';
import { api } from '../api';
import { useFeedback } from './ui/feedback-context';
import { NodeUpdatesCard } from './NodeUpdatesCard';
import { pluginApiFetch } from './plugin-runtime-client';
import { copyToClipboard } from '../utils';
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
  const [inputDrafts, setInputDrafts] = useState<Record<number, Record<string, string | boolean>>>({});
  const [logsModal, setLogsModal] = useState<{ server: Server; logs: string; loading: boolean } | null>(null);
  const dockerInputs = plugin.docker?.inputs ?? [];

  const defaultInputValues = (): Record<string, string | boolean> => Object.fromEntries(dockerInputs.map((input) => [
    input.key,
    input.type === 'boolean' ? ['1', 'true', 'yes', 'on'].includes((input.default ?? '').toLowerCase()) : (input.default ?? ''),
  ]));
  const inputValuesFor = (serverId: number): Record<string, string | boolean> => ({
    ...defaultInputValues(),
    ...(inputDrafts[serverId] ?? {}),
  });
  const setInputValue = (serverId: number, key: string, value: string | boolean) => {
    setInputDrafts((prev) => ({
      ...prev,
      [serverId]: { ...defaultInputValues(), ...(prev[serverId] ?? {}), [key]: value },
    }));
  };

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
      const updated = await api.installServerPlugin(
        server.id,
        plugin.id,
        dockerInputs.length > 0 ? inputValuesFor(server.id) : undefined,
      );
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

  const handleRestart = async (server: Server) => {
    setBusyServerId(server.id);
    try {
      const updated = await api.restartServerPlugin(server.id, plugin.id);
      setInstances((prev) => ({ ...prev, [server.id]: updated }));
      toast(`«${plugin.name}» перезапущен на «${server.name}»`, 'success');
    } catch (err: any) {
      toast(err.message, 'error');
    } finally {
      setBusyServerId(null);
    }
  };

  const handleUpdate = async (server: Server) => {
    const ok = await confirm({
      title: `Обновить образ «${plugin.name}» на «${server.name}»?`,
      message: 'Панель скачает свежий Docker-образ и пересоздаст контейнер с сохранением параметров и секретов.',
      confirmLabel: 'Обновить',
    });
    if (!ok) return;
    setBusyServerId(server.id);
    try {
      const updated = await api.updateServerPlugin(server.id, plugin.id);
      setInstances((prev) => ({ ...prev, [server.id]: updated }));
      toast(`Образ «${plugin.name}» обновлён на «${server.name}»`, 'success');
    } catch (err: any) {
      toast(err.message, 'error');
    } finally {
      setBusyServerId(null);
    }
  };

  const refreshLogs = async (server: Server) => {
    try {
      const result = await api.getServerPluginLogs(server.id, plugin.id, 200);
      setLogsModal((prev) => prev && prev.server.id === server.id ? { ...prev, logs: result.logs, loading: false } : prev);
    } catch (err: any) {
      toast(err.message, 'error');
      setLogsModal((prev) => prev && prev.server.id === server.id ? { ...prev, loading: false } : prev);
    }
  };

  const openLogs = (server: Server) => {
    setLogsModal({ server, logs: '', loading: true });
    void refreshLogs(server);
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

  const copy = async (value: string, label: string) => {
    if (await copyToClipboard(value)) toast(`Скопировано: ${label}`, 'success');
    else toast('Не удалось скопировать', 'error');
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
                            onClick={() => openLogs(s)}
                            title="Логи контейнера"
                            className="min-h-10 min-w-10 inline-flex items-center justify-center lg:min-h-0 lg:min-w-0 p-1.5 bg-soft hover:bg-soft-2 border border-line rounded-lg text-muted hover:text-ink transition disabled:opacity-50"
                          >
                            <ScrollText className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleRestart(s)}
                            title="Перезапустить контейнер"
                            className="min-h-10 min-w-10 inline-flex items-center justify-center lg:min-h-0 lg:min-w-0 p-1.5 bg-soft hover:bg-soft-2 border border-line rounded-lg text-muted hover:text-ink transition disabled:opacity-50"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleUpdate(s)}
                            title="Обновить образ и пересоздать контейнер"
                            className="min-h-10 min-w-10 inline-flex items-center justify-center lg:min-h-0 lg:min-w-0 p-1.5 bg-soft hover:bg-soft-2 border border-line rounded-lg text-muted hover:text-ink transition disabled:opacity-50"
                          >
                            <Download className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleCheck(s)}
                            title="Проверить статус"
                            className="min-h-10 min-w-10 inline-flex items-center justify-center lg:min-h-0 lg:min-w-0 p-1.5 bg-soft hover:bg-soft-2 border border-line rounded-lg text-muted hover:text-ink transition disabled:opacity-50"
                          >
                            <RefreshCw className={`w-3.5 h-3.5 ${isBusy ? 'animate-spin' : ''}`} />
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleRemove(s, item)}
                            title="Удалить с сервера"
                            className="ml-1 min-h-10 min-w-10 inline-flex items-center justify-center lg:min-h-0 lg:min-w-0 p-1.5 bg-soft hover:bg-bad-soft border border-line rounded-lg text-muted hover:text-bad transition disabled:opacity-50"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </>
                      )}
                    </div>
                  )}
                </div>

                {(!item || item.status === 'not_installed') && dockerInputs.length > 0 && !readOnly && (
                  <div className="space-y-2.5 pt-3 border-t border-line/70">
                    <div className="text-faint">Параметры установки</div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      {dockerInputs.map((input) => {
                        const values = inputValuesFor(s.id);
                        if (input.type === 'boolean') {
                          return (
                            <label key={input.key} className="flex items-center gap-2 bg-paper border border-line rounded-lg px-3 py-2 text-muted">
                              <input
                                type="checkbox"
                                checked={values[input.key] === true}
                                disabled={isBusy}
                                onChange={(event) => setInputValue(s.id, input.key, event.target.checked)}
                              />
                              <span>{input.label}{input.required ? ' *' : ''}</span>
                            </label>
                          );
                        }
                        return (
                          <label key={input.key} className="block text-faint">
                            <span>{input.label}{input.required ? ' *' : ''}</span>
                            <input
                              type={input.type === 'password' ? 'password' : input.type === 'number' ? 'number' : 'text'}
                              value={String(values[input.key] ?? '')}
                              min={input.min}
                              max={input.max}
                              placeholder={input.placeholder}
                              required={input.required}
                              disabled={isBusy}
                              autoComplete={input.type === 'password' ? 'new-password' : 'off'}
                              onChange={(event) => setInputValue(s.id, input.key, event.target.value)}
                              className="mt-1 w-full bg-paper border border-line rounded-lg px-3 py-2 text-xs text-ink focus:border-brand focus:outline-none disabled:opacity-50"
                            />
                          </label>
                        );
                      })}
                    </div>
                  </div>
                )}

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
                          className="min-h-10 min-w-10 inline-flex items-center justify-center lg:min-h-0 lg:min-w-0 p-1 text-muted hover:text-ink shrink-0"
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

      {logsModal && (
        <ModalShell label={`Логи плагина «${plugin.name}»`} onClose={() => setLogsModal(null)}>
          <div className="w-full max-w-3xl max-h-[85vh] flex flex-col bg-card border border-line rounded-xl shadow-2xl overflow-hidden">
            <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-line">
              <div className="min-w-0">
                <h3 className="text-sm font-medium text-ink">Логи «{plugin.name}»</h3>
                <p className="text-xs text-muted font-mono truncate">{logsModal.server.name}</p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={logsModal.loading}
                  onClick={() => {
                    setLogsModal((prev) => prev ? { ...prev, loading: true } : prev);
                    void refreshLogs(logsModal.server);
                  }}
                  className="p-1.5 bg-soft hover:bg-soft-2 border border-line rounded-lg text-muted hover:text-ink transition disabled:opacity-50"
                  title="Обновить логи"
                  data-autofocus
                >
                  <RefreshCw className={`w-4 h-4 ${logsModal.loading ? 'animate-spin' : ''}`} />
                </button>
                <button
                  type="button"
                  onClick={() => setLogsModal(null)}
                  className="px-3 py-1.5 bg-soft hover:bg-soft-2 border border-line rounded-lg text-muted hover:text-ink transition"
                >
                  Закрыть
                </button>
              </div>
            </div>
            <pre className="flex-1 overflow-auto p-4 font-mono text-xs leading-relaxed text-muted whitespace-pre-wrap break-all">{logsModal.logs || (logsModal.loading ? 'Загрузка логов…' : 'Логи пусты')}</pre>
          </div>
        </ModalShell>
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
  onInstallServer?: (server: Server) => void;
  onEditParams?: (server: Server) => void;
  onChanged: () => void;
  section: PluginSectionId;
  onNavigateSection: (section: PluginSectionId) => void;
}> = ({ plugin, servers, readOnly, onOpenServer, onInstallServer, onEditParams, onChanged, section, onNavigateSection }) => {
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
  const onInstallServerRef = React.useRef(onInstallServer);
  const onEditParamsRef = React.useRef(onEditParams);
  const onChangedRef = React.useRef(onChanged);
  const onNavigateSectionRef = React.useRef(onNavigateSection);
  useEffect(() => {
    serversRef.current = servers;
    toastRef.current = toast;
    confirmRef.current = confirm;
    alertRef.current = alert;
    onOpenServerRef.current = onOpenServer;
    onInstallServerRef.current = onInstallServer;
    onEditParamsRef.current = onEditParams;
    onChangedRef.current = onChanged;
    onNavigateSectionRef.current = onNavigateSection;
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
        const cleanup = mod.mount(hostRef.current, {
          pluginId: plugin.id,
          version: plugin.installed_version || plugin.version,
          apiBase: `/api/p/${encodeURIComponent(plugin.id)}`,
          apiFetch: pluginApiFetch,
          servers: serversRef.current,
          getServers: () => serversRef.current,
          readOnly,
          toast: (...args: unknown[]) => (toastRef.current as (...a: unknown[]) => void)(...args),
          confirm: (...args: unknown[]) => (confirmRef.current as (...a: unknown[]) => unknown)(...args),
          alert: (...args: unknown[]) => (alertRef.current as (...a: unknown[]) => unknown)(...args),
          onOpenServer: (id: number) => onOpenServerRef.current(id),
          onInstallServer: (server: Server) => onInstallServerRef.current?.(server),
          onEditParams: (server: Server) => onEditParamsRef.current?.(server),
          onChanged: () => onChangedRef.current(),
          section,
          onNavigateSection: (nextSection: string) => onNavigateSectionRef.current(nextSection),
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
  }, [plugin.id, plugin.installed_version, plugin.version, readOnly, section]);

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
      <div className="runtime-view" ref={hostRef} />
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
  const menu = getPluginMenu(plugin, readOnly);
  const currentSection = menu.some((m) => m.id === activeSection) ? activeSection : (menu[0]?.id ?? 'instances');
  const builtinVpnPlugin = plugin.id === 'amneziawg' || plugin.id === 'vless-reality';
  const externalNodesSection = currentSection === 'nodes' && builtinVpnPlugin;
  const customRuntimeWorkspace = plugin.kind === 'runtime' && !builtinVpnPlugin;
  const externalWorkspace = plugin.has_client_bundle && (currentSection === 'main' || externalNodesSection || customRuntimeWorkspace);

  const subscriptionActive = !readOnly && !customRuntimeWorkspace && currentSection === 'subscription';
  const [subscriptionVisited, setSubscriptionVisited] = useState(subscriptionActive);
  if (subscriptionActive && !subscriptionVisited) setSubscriptionVisited(true);
  const subscriptionMounted = subscriptionVisited || subscriptionActive;
  const subscriptionPane = subscriptionMounted ? (
    <div hidden={!subscriptionActive}>
      <SubscriptionSettingsView subscribers={subscribers} publicUrl={subscriptionBase} />
    </div>
  ) : null;

  const vlessServers = servers.filter((s) => s.protocol === 'vless' && s.status !== 'uninstalled');
  const badgeFor = (id: PluginSectionId): number | null => {
    if (id === 'subscribers' && subscribers.length > 0) return subscribers.length;
    if (id === 'bridges' && bridges.length > 0) return bridges.length;
    if (id === 'nodes') {
      const count = plugin.id === 'vless-reality'
        ? vlessServers.length
        : servers.filter((s) => s.protocol !== 'vless' && s.status !== 'uninstalled').length;
      return count > 0 ? count : null;
    }
    return null;
  };

  return (
    <div className="module-workspace">
      {/* Заголовок и собственное меню плагина */}
      <div className="module-shelf space-y-4">
        <div className="module-art" aria-hidden="true" />
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            <div data-plugin={plugin.id} className="plugin-glyph size-12 rounded-xl flex items-center justify-center shrink-0">
              {React.createElement(getPluginIcon(plugin), { className: 'size-6' })}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="chrome-title text-2xl wrap-anywhere">{plugin.name}</h2>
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
            className="flex items-center gap-1.5 flex-wrap lg:flex-col lg:items-stretch pt-3 border-t border-line"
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
                  className={`max-w-full inline-flex items-center gap-1.5 px-3 min-h-10 rounded-lg text-xs wrap-anywhere transition ${
                    active
                      ? 'bg-brand-soft text-brand font-medium border border-brand/40'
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

      <div className="module-content min-w-0 flex-1 space-y-4">
        {/* Содержимое выбранной функции плагина */}
        {subscriptionPane && (
          <React.Suspense fallback={<div className="py-16 text-center text-xs text-faint">Загрузка раздела…</div>}>
            {subscriptionPane}
          </React.Suspense>
        )}
        <React.Suspense fallback={<div className="py-16 text-center text-xs text-faint">Загрузка раздела…</div>}>
          {subscriptionActive ? null : externalWorkspace ? (
            <ExternalPluginMount
              plugin={plugin}
              servers={servers}
              readOnly={readOnly}
              onOpenServer={onOpenServer}
              onInstallServer={onInstallServer}
              onEditParams={onEditParams}
              onChanged={onChanged}
              section={currentSection}
              onNavigateSection={onSelectSection}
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
          ) : currentSection === 'bridges' ? (
            <BridgesView servers={servers} onSubscriptionUrlChange={onSubscriptionUrlChange} />
          ) : currentSection === 'partners' ? (
            <PartnersView servers={servers} publicUrl={publicUrl} onChanged={onChanged} />
          ) : currentSection === 'updates' ? (
            <NodeUpdatesCard onChanged={onChanged} />
          ) : externalNodesSection ? (
            <div className="bg-card border border-line rounded-2xl p-8 text-center text-xs text-muted">
              Клиентский модуль плагина не загружен. Обновите или переустановите плагин в каталоге плагинов, чтобы открыть раздел нод.
            </div>
          ) : plugin.kind === 'docker-service' ? (
            <DockerPluginInstances plugin={plugin} servers={servers} readOnly={readOnly} onOpenServer={onOpenServer} />
          ) : (
            <div className="bg-card border border-line rounded-2xl p-6 text-xs text-muted">
              У этого плагина нет дополнительных разделов интерфейса.
            </div>
          )}
        </React.Suspense>
      </div>
    </div>
  );
};
