import React, { useEffect, useMemo, useState } from 'react';
import {
  Puzzle,
  ArrowLeft,
  Check,
  Download,
  Trash2,
  RefreshCw,
  Plus,
  Search,
  History,
  Globe,
  ShieldCheck,
  ArrowUpCircle,
  ExternalLink,
} from 'lucide-react';
import type { CatalogPluginItem, PluginCategory, PluginPermission, PluginRepoInfo } from '../types';
import { getPluginIcon } from '../plugins/menu';
import { api } from '../api';
import { useFeedback } from './ui/feedback-context';

interface PluginsViewProps {
  readOnly?: boolean;
  workspaces?: CatalogPluginItem[];
  initialPluginId?: string | null;
  onOpenPlugin?: (pluginId: string) => void;
  onChanged?: () => void;
}

const CATEGORY_LABELS: Record<'all' | PluginCategory, string> = {
  all: 'Все',
  vpn: 'VPN',
  service: 'Сервисы',
  network: 'Сеть',
  utility: 'Утилиты',
};

const PERMISSION_LABELS: Record<PluginPermission, string> = {
  db: 'База данных панели',
  ssh: 'SSH-доступ к нодам',
  telegram: 'Уведомления в Telegram',
  settings: 'Настройки плагина',
  scheduler: 'Фоновые задачи',
  lifecycle: 'Жизненный цикл нод',
  tls: 'TLS-сертификаты',
  secrets: 'Шифрование секретов',
  protocols: 'VPN-протоколы',
  backups: 'Резервные копии',
  subscriptions: 'Подписки',
};

const pluginSdkVersion = (plugin: CatalogPluginItem): number => plugin.sdk_version ?? 1;
const isSdk5RuntimePlugin = (plugin: CatalogPluginItem): boolean => plugin.kind === 'runtime' && pluginSdkVersion(plugin) >= 5;
const permissionLabels = (plugin: CatalogPluginItem): string[] =>
  (plugin.permissions ?? []).map((permission) => PERMISSION_LABELS[permission] ?? permission);

const sdkBadge = (plugin: CatalogPluginItem): string => `SDK v${pluginSdkVersion(plugin)}`;

type PluginHistoryEntry = {
  id: number;
  plugin_id: string;
  version: string;
  sdk_version: number | null;
  recorded_at: string;
};

export const PluginsView: React.FC<PluginsViewProps> = ({ readOnly = false, workspaces = [], initialPluginId = null, onOpenPlugin, onChanged }) => {
  const { toast, confirm } = useFeedback();
  const [catalog, setCatalog] = useState<CatalogPluginItem[]>([]);
  const [repos, setRepos] = useState<PluginRepoInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<'catalog' | 'repos'>('catalog');
  const [category, setCategory] = useState<'all' | PluginCategory>('all');
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(initialPluginId);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [updateProgress, setUpdateProgress] = useState<{ done: number; total: number } | null>(null);
  const [repoUrl, setRepoUrl] = useState('');
  const [addingRepo, setAddingRepo] = useState(false);
  const [historyPluginId, setHistoryPluginId] = useState<string | null>(null);
  const [historyEntries, setHistoryEntries] = useState<PluginHistoryEntry[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);

  const resetHistory = () => {
    setHistoryPluginId(null);
    setHistoryEntries([]);
    setHistoryLoading(false);
  };

  const closeDetails = () => {
    resetHistory();
    setSelectedId(null);
  };

  const openDetails = (pluginId: string) => {
    resetHistory();
    setSelectedId(pluginId);
  };

  const load = async () => {
    try {
      const data = await api.getPlugins();
      setCatalog(data.catalog);
      setRepos(data.repos);
    } catch (err: any) {
      toast(err.message, 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    api
      .getPlugins()
      .then((data) => {
        if (cancelled) return;
        setCatalog(data.catalog);
        setRepos(data.repos);
      })
      .catch((err: any) => {
        if (!cancelled) toast(err.message, 'error');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [toast]);

  const selected = useMemo(
    () => (selectedId ? catalog.find((p) => p.id === selectedId) ?? null : null),
    [catalog, selectedId],
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return catalog.filter((p) => {
      if (category !== 'all' && p.category !== category) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        p.short_description.toLowerCase().includes(q) ||
        p.id.toLowerCase().includes(q)
      );
    });
  }, [catalog, category, search]);

  const updatablePlugins = useMemo(
    () => catalog.filter((p) => p.installed && p.update_available),
    [catalog],
  );

  const confirmSdk5Review = async (plugin: CatalogPluginItem): Promise<boolean> => {
    if (!isSdk5RuntimePlugin(plugin)) return true;
    const nextPerms = plugin.permissions ?? [];
    const labels = permissionLabels(plugin);
    const action = plugin.installed ? 'обновлением' : 'установкой';
    const nextSdk = pluginSdkVersion(plugin);

    let detailsText: string;
    if (plugin.installed && (plugin.installed_sdk_version ?? 0) >= 5 && Array.isArray(plugin.installed_permissions)) {
      const prevSet = new Set(plugin.installed_permissions);
      const nextSet = new Set(nextPerms);
      const added = nextPerms.filter((p) => !prevSet.has(p));
      const removed = plugin.installed_permissions.filter((p) => !nextSet.has(p));
      const kept = nextPerms.filter((p) => prevSet.has(p));
      const sections: string[] = [];
      if (added.length > 0) {
        sections.push(`Новые разрешения:\n${added.map((p) => `+ ${PERMISSION_LABELS[p] ?? p}`).join('\n')}`);
      }
      if (removed.length > 0) {
        sections.push(`Снятые разрешения:\n${removed.map((p) => `− ${PERMISSION_LABELS[p] ?? p}`).join('\n')}`);
      }
      if (kept.length > 0) {
        const heading = added.length === 0 && removed.length === 0 ? 'Состав разрешений не изменился:' : 'Сохраняются:';
        sections.push(`${heading}\n${kept.map((p) => `• ${PERMISSION_LABELS[p] ?? p}`).join('\n')}`);
      }
      detailsText = sections.length > 0
        ? sections.join('\n\n')
        : '• Плагин не запрашивает дополнительных разрешений SDK';
    } else if (plugin.installed && plugin.installed_sdk_version !== undefined && plugin.installed_sdk_version < 5) {
      const permissionsText = labels.length > 0
        ? labels.map((label) => `• ${label}`).join('\n')
        : '• Плагин не запрашивает дополнительных разрешений SDK';
      detailsText =
        `Переход с SDK v${plugin.installed_sdk_version} на SDK v${nextSdk}: права плагина теперь ограничены явным списком:\n\n` +
        permissionsText;
    } else {
      detailsText = labels.length > 0
        ? labels.map((label) => `• ${label}`).join('\n')
        : '• Плагин не запрашивает дополнительных разрешений SDK';
    }

    return confirm({
      title: `Разрешения плагина «${plugin.name}»`,
      message:
        `Перед ${action} проверьте возможности, которые получит модуль Plugin SDK v${nextSdk}:\n\n` +
        `${detailsText}\n\n` +
        `Код runtime-плагина выполняется в процессе панели. Продолжайте только если доверяете источнику «${plugin.repo_name}».`,
      confirmLabel: plugin.installed ? 'Обновить' : 'Установить',
      cancelLabel: 'Отмена',
    });
  };

  const handleInstall = async (plugin: CatalogPluginItem) => {
    if (!(await confirmSdk5Review(plugin))) return;
    setBusyId(plugin.id);
    try {
      await api.installPlugin(plugin.id);
      toast(
        plugin.installed ? `Плагин «${plugin.name}» обновлён до ${plugin.version}` : `Плагин «${plugin.name}» установлен`,
        'success',
      );
      await load();
      onChanged?.();
    } catch (err: any) {
      toast(err.message, 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleUpdateAll = async () => {
    if (updateProgress || updatablePlugins.length === 0) return;
    for (const plugin of updatablePlugins) {
      if (!(await confirmSdk5Review(plugin))) return;
    }
    const total = updatablePlugins.length;
    let updated = 0;
    let failed = 0;
    setUpdateProgress({ done: 0, total });
    try {
      for (const plugin of updatablePlugins) {
        try {
          await api.installPlugin(plugin.id);
          updated += 1;
        } catch {
          failed += 1;
        }
        setUpdateProgress({ done: updated + failed, total });
      }
      await load();
      onChanged?.();
      if (failed === 0) {
        toast(`Обновлены все плагины (${updated})`, 'success');
      } else {
        toast(`Обновлено: ${updated}, не удалось: ${failed}`, updated > 0 ? 'info' : 'error');
      }
    } finally {
      setUpdateProgress(null);
    }
  };

  const handleUninstall = async (plugin: CatalogPluginItem) => {
    const ok = await confirm({
      title: `Отключить плагин «${plugin.name}»?`,
      message:
        'Плагин будет отключён в интерфейсе панели. Уже запущенные контейнеры и данные на ваших серверах не удаляются — вы сможете включить плагин обратно в любой момент.',
      danger: true,
      confirmLabel: 'Отключить',
    });
    if (!ok) return;
    setBusyId(plugin.id);
    try {
      await api.uninstallPlugin(plugin.id);
      toast(`Плагин «${plugin.name}» отключён`, 'success');
      await load();
      onChanged?.();
    } catch (err: any) {
      toast(err.message, 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleToggleHistory = async (plugin: CatalogPluginItem) => {
    if (historyPluginId === plugin.id) {
      setHistoryPluginId(null);
      return;
    }
    setHistoryPluginId(plugin.id);
    setHistoryLoading(true);
    try {
      setHistoryEntries(await api.getPluginHistory(plugin.id));
    } catch (err: any) {
      setHistoryPluginId(null);
      setHistoryEntries([]);
      toast(err.message, 'error');
    } finally {
      setHistoryLoading(false);
    }
  };

  const handleRollback = async (plugin: CatalogPluginItem, entry: PluginHistoryEntry) => {
    const ok = await confirm({
      title: `Откатить плагин «${plugin.name}»?`,
      message: `Будет восстановлена версия v${entry.version}, записанная в истории панели. Текущая установленная версия будет заменена.`,
      danger: true,
      confirmLabel: 'Откатить',
    });
    if (!ok) return;
    setBusyId(plugin.id);
    try {
      await api.rollbackPlugin(plugin.id, entry.version);
      toast(`Плагин «${plugin.name}» откачен до v${entry.version}`, 'success');
      await load();
      const entries = await api.getPluginHistory(plugin.id).catch(() => null);
      if (entries) setHistoryEntries(entries);
      onChanged?.();
    } catch (err: any) {
      toast(err.message, 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleAddRepo = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!repoUrl.trim()) return;
    setAddingRepo(true);
    try {
      const repo = await api.addPluginRepo(repoUrl.trim());
      setRepoUrl('');
      toast(`Репозиторий «${repo.name}» добавлен (${repo.plugin_count} плагинов)`, 'success');
      await load();
    } catch (err: any) {
      toast(err.message, 'error');
    } finally {
      setAddingRepo(false);
    }
  };

  const handleSyncRepo = async (repo: PluginRepoInfo) => {
    setBusyId(repo.id);
    try {
      const updated = await api.syncPluginRepo(repo.id);
      toast(`Репозиторий «${updated.name}» обновлён`, 'success');
      await load();
    } catch (err: any) {
      toast(err.message, 'error');
      await load();
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteRepo = async (repo: PluginRepoInfo) => {
    const ok = await confirm({
      title: `Удалить репозиторий «${repo.name}»?`,
      message: 'Новые плагины из этого репозитория перестанут отображаться в каталоге. Уже установленные плагины сохранятся.',
      danger: true,
      confirmLabel: 'Удалить',
    });
    if (!ok) return;
    setBusyId(repo.id);
    try {
      await api.deletePluginRepo(repo.id);
      toast(`Репозиторий «${repo.name}» удалён`, 'success');
      await load();
    } catch (err: any) {
      toast(err.message, 'error');
    } finally {
      setBusyId(null);
    }
  };

  if (loading) {
    return <div className="py-16 text-center text-xs text-faint">Загрузка каталога плагинов…</div>;
  }

  // ===== Страничка отдельного плагина =====
  if (selected) {
    const isBusy = busyId === selected.id || updateProgress !== null;
    return (
      <div className="space-y-5">
        <button
          type="button"
          data-guest-ok
          onClick={closeDetails}
          className="inline-flex items-center gap-1.5 text-xs text-muted hover:text-ink transition"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>Назад в каталог</span>
        </button>

        <div className="bg-card border border-line rounded-2xl p-5 sm:p-6 space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-1.5 min-w-0">
              <div className="flex items-center gap-2.5 flex-wrap">
                <h2 className="text-xl font-semibold text-ink tracking-tight">{selected.name}</h2>
                <span className="text-xs font-mono px-2 py-0.5 rounded bg-soft text-muted">
                  v{selected.version}
                </span>
                {selected.kind === 'runtime' && (
                  <span className="text-xs font-mono px-2 py-0.5 rounded bg-info-soft text-info">
                    {sdkBadge(selected)}
                  </span>
                )}
                <span className="text-xs px-2 py-0.5 rounded bg-soft text-muted">
                  {CATEGORY_LABELS[selected.category]}
                </span>
                {selected.installed && (
                  <span className="inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-full bg-ok-soft text-ok font-medium">
                    <Check className="w-3 h-3" />
                    Установлен{selected.installed_version && selected.installed_version !== selected.version ? ` (v${selected.installed_version})` : ''}
                  </span>
                )}
              </div>
              <p className="text-sm text-muted">{selected.short_description}</p>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-faint pt-0.5">
                <span>Автор: <span className="text-muted">{selected.author}</span></span>
                <span>·</span>
                <span className="inline-flex items-center gap-1">
                  {selected.repo_builtin ? <ShieldCheck className="w-3.5 h-3.5 text-ok" /> : <Globe className="w-3.5 h-3.5 text-muted" />}
                  {selected.repo_name}
                </span>
                <span>·</span>
                <span className="font-mono">{selected.id}</span>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0 flex-wrap">
              {selected.installed && onOpenPlugin && (
                <button
                  type="button"
                  data-guest-ok
                  onClick={() => onOpenPlugin(selected.id)}
                  className="inline-flex items-center gap-1.5 bg-brand text-on-accent font-semibold text-xs px-4 py-2 rounded-lg btn-press"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>Открыть меню</span>
                </button>
              )}
              {!readOnly && (
                !selected.installed ? (
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => handleInstall(selected)}
                    className="inline-flex items-center gap-1.5 bg-brand text-on-accent font-semibold text-xs px-4 py-2 rounded-lg btn-press disabled:opacity-50"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>{isBusy ? 'Установка…' : 'Установить'}</span>
                  </button>
                ) : (
                  <>
                    {selected.update_available && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleInstall(selected)}
                        className="inline-flex items-center gap-1.5 bg-brand text-on-accent font-semibold text-xs px-4 py-2 rounded-lg btn-press disabled:opacity-50"
                      >
                        <ArrowUpCircle className="w-3.5 h-3.5" />
                        <span>{isBusy ? 'Обновление…' : `Обновить до v${selected.version}`}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => handleToggleHistory(selected)}
                      className="inline-flex items-center gap-1.5 bg-soft hover:bg-soft-2 border border-line text-ink text-xs font-medium px-3.5 py-2 rounded-lg transition disabled:opacity-50"
                    >
                      <History className={`w-3.5 h-3.5 ${historyLoading && historyPluginId === selected.id ? 'animate-pulse' : ''}`} />
                      <span>{historyPluginId === selected.id ? 'Скрыть историю' : 'История'}</span>
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => handleUninstall(selected)}
                      className="inline-flex items-center gap-1.5 bg-soft hover:bg-bad-soft text-muted hover:text-bad border border-line text-xs font-medium px-3.5 py-2 rounded-lg transition disabled:opacity-50"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Отключить</span>
                    </button>
                  </>
                )
              )}
            </div>
          </div>

          <div className="pt-4 border-t border-line space-y-2">
            <h3 className="text-xs font-medium text-muted">Описание</h3>
            <p className="text-sm text-ink/90 leading-relaxed whitespace-pre-line">{selected.description}</p>
          </div>

          {isSdk5RuntimePlugin(selected) && (
            <div className="pt-4 border-t border-line space-y-3">
              <div className="space-y-1">
                <h3 className="text-xs font-medium text-muted">Разрешения Plugin SDK v{pluginSdkVersion(selected)}</h3>
                <p className="text-xs text-faint">
                  Разрешения управляют доступом к API SDK. Код плагина выполняется в процессе панели без изоляции.
                </p>
              </div>
              {permissionLabels(selected).length > 0 ? (
                <div className="flex flex-wrap gap-1.5">
                  {permissionLabels(selected).map((label) => (
                    <span key={label} className="px-2.5 py-1 rounded-full bg-info-soft text-info border border-line text-xs font-medium">
                      {label}
                    </span>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-muted bg-paper border border-line rounded-lg px-3 py-2">
                  Плагин не запрашивает дополнительных разрешений SDK.
                </p>
              )}
            </div>
          )}

          {selected.kind === 'docker-service' && selected.docker && (
            <div className="pt-4 border-t border-line space-y-2">
              <h3 className="text-xs font-medium text-muted">Параметры Docker-сервиса</h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                <div className="bg-paper border border-line rounded-lg px-3 py-2">
                  <div className="text-faint">Образ</div>
                  <div className="font-mono text-ink mt-0.5 break-all">{selected.docker.image}</div>
                </div>
                <div className="bg-paper border border-line rounded-lg px-3 py-2">
                  <div className="text-faint">Порты</div>
                  <div className="font-mono text-ink mt-0.5">
                    {selected.docker.ports?.length
                      ? selected.docker.ports.map((p) => `${p.host}/${p.protocol ?? 'tcp'}`).join(', ')
                      : selected.docker.network_mode === 'host'
                        ? 'host network'
                        : '—'}
                  </div>
                </div>
              </div>
            </div>
          )}

          {selected.installed && historyPluginId === selected.id && (
            <div className="pt-4 border-t border-line space-y-3">
              <div className="flex items-center gap-2 text-xs font-medium text-muted">
                <History className="w-3.5 h-3.5" />
                <span>История установки</span>
              </div>
              {historyLoading ? (
                <p className="text-xs text-faint">Загрузка истории…</p>
              ) : historyEntries.length === 0 ? (
                <p className="text-xs text-faint">Записей о прошлых версиях пока нет.</p>
              ) : (
                <div className="space-y-2">
                  {historyEntries.map((entry) => {
                    const current = entry.version === (selected.installed_version ?? selected.version);
                    return (
                      <div key={entry.id} className="bg-paper border border-line rounded-xl px-3.5 py-3 flex flex-wrap items-center justify-between gap-3">
                        <div className="flex flex-wrap items-center gap-2 min-w-0">
                          <span className="font-mono text-xs font-semibold text-ink">v{entry.version}</span>
                          {entry.sdk_version !== null && (
                            <span className="text-xs font-mono px-2 py-0.5 rounded bg-info-soft text-info">SDK v{entry.sdk_version}</span>
                          )}
                          {current && (
                            <span className="text-xs px-2 py-0.5 rounded-full bg-ok-soft text-ok font-medium">Текущая</span>
                          )}
                        </div>
                        <div className="flex items-center gap-2.5 shrink-0">
                          <time dateTime={entry.recorded_at} className="font-mono text-xs text-faint">{entry.recorded_at}</time>
                          {!current && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleRollback(selected, entry)}
                              className="inline-flex items-center gap-1 bg-soft hover:bg-warn-soft border border-line text-ink hover:text-warn text-xs font-medium px-2.5 py-1.5 rounded-lg transition disabled:opacity-50"
                            >
                              Откатить
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* История версий с изменениями */}
          <div className="pt-4 border-t border-line space-y-3">
            <div className="flex items-center gap-2 text-xs font-medium text-muted">
              <History className="w-3.5 h-3.5" />
              <span>История версий</span>
            </div>
            {selected.changelog.length === 0 ? (
              <p className="text-xs text-faint">Автор не указал историю изменений.</p>
            ) : (
              <div className="space-y-3">
                {selected.changelog.map((entry) => (
                  <div key={entry.version} className="bg-paper border border-line rounded-xl p-3.5 space-y-1.5">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-mono font-semibold text-ink">v{entry.version}</span>
                      {entry.date && <span className="font-mono text-faint">{entry.date}</span>}
                    </div>
                    <ul className="list-disc list-inside space-y-1 text-xs text-muted">
                      {entry.changes.map((line, i) => (
                        <li key={i}>{line}</li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  // ===== Главная страница «Плагины» (Каталог / Репозитории) =====
  return (
    <div className="module-library">
      {tab === 'catalog' && workspaces.length > 0 && onOpenPlugin && (
        <section aria-label="Установленные плагины" className="module-shelf">
          <div className="module-art" aria-hidden="true" />
          <h1 className="chrome-title text-3xl mb-3">Мои плагины</h1>
          <div className="module-launchers">
            {workspaces.map(plugin => {
              const Icon = getPluginIcon(plugin);
              return <button key={plugin.id} type="button" aria-label={plugin.name} data-guest-ok onClick={() => onOpenPlugin(plugin.id)}
                className="flex items-center gap-3 rounded-xl px-2 py-3 text-left hover:bg-brand-soft btn-press min-w-0">
                <span data-plugin={plugin.id} className="plugin-glyph size-10 shrink-0 rounded-xl grid place-items-center">
                  <Icon className="size-5" />
                </span>
                <span className="min-w-0">
                  <span className="block font-semibold truncate">{plugin.name}</span>
                  <span className="block text-xs text-muted truncate mt-1">{plugin.short_description}</span>
                </span>
                <ExternalLink size={15} className="ml-auto shrink-0 text-muted" />
              </button>;
            })}
          </div>
        </section>
      )}
      <div className="min-w-0 flex-1 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex rounded-lg bg-card border border-line p-0.5" role="tablist" aria-label="Разделы плагинов" data-guest-ok>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'catalog'}
              onClick={() => setTab('catalog')}
              className={`px-3 py-1.5 rounded-md text-xs font-medium transition ${
                tab === 'catalog' ? 'bg-soft-2 text-ink' : 'text-muted hover:text-ink'
              }`}
            >
              Каталог ({catalog.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'repos'}
              onClick={() => setTab('repos')}
              className={`px-3 py-1.5 rounded-md text-xs font-medium transition ${
                tab === 'repos' ? 'bg-soft-2 text-ink' : 'text-muted hover:text-ink'
              }`}
            >
              Репозитории ({repos.length})
            </button>
          </div>

          {tab === 'catalog' && (
            <div className="flex items-center gap-2 flex-wrap">
              {!readOnly && updatablePlugins.length >= 2 && (
                <button
                  type="button"
                  disabled={updateProgress !== null || busyId !== null}
                  onClick={handleUpdateAll}
                  className="inline-flex items-center gap-1.5 bg-brand text-on-accent font-semibold text-xs px-3.5 py-2 rounded-lg btn-press disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${updateProgress ? 'animate-spin' : ''}`} />
                  <span>
                    {updateProgress
                      ? `Обновление ${updateProgress.done}/${updateProgress.total}…`
                      : `Обновить все (${updatablePlugins.length})`}
                  </span>
                </button>
              )}
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-faint absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Поиск плагинов…"
                  data-guest-ok
                  className="bg-paper border border-line rounded-lg pl-8 pr-3 py-1.5 text-xs text-ink placeholder-faint w-48 sm:w-56"
                />
              </div>
              <div className="inline-flex rounded-lg bg-card border border-line p-0.5 overflow-x-auto max-w-full" data-guest-ok>
                {(['all', 'vpn', 'service', 'network', 'utility'] as const).map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setCategory(cat)}
                    className={`px-2.5 py-1 rounded-md text-xs transition shrink-0 ${
                      category === cat ? 'bg-soft-2 text-ink font-medium' : 'text-muted hover:text-ink'
                    }`}
                  >
                    {CATEGORY_LABELS[cat]}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        {tab === 'catalog' ? (
          filtered.length === 0 ? (
            <div className="bg-card border border-line rounded-2xl p-8 text-center text-xs text-faint">
              Плагины по выбранному фильтру не найдены.
            </div>
          ) : (
            <div className="flex flex-col gap-2" role="list" aria-label="Каталог плагинов">
              {filtered.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  role="listitem"
                  data-guest-ok
                  onClick={() => openDetails(p.id)}
                  className="group text-left bg-card border border-line hover:border-brand rounded-xl p-4 flex flex-col xl:flex-row xl:items-center justify-between gap-3 transition cursor-pointer"
                >
                  <div className="space-y-2 min-w-0 flex-1">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <Puzzle className="w-4 h-4 text-muted shrink-0" />
                        <span className="text-sm font-semibold text-ink truncate">{p.name}</span>
                      </div>
                      <span className="shrink-0 text-right">
                        <span className="block text-xs font-mono text-faint">v{p.version}</span>
                        {p.kind === 'runtime' && (
                          <span className="block text-xs font-mono text-info mt-0.5">{sdkBadge(p)}</span>
                        )}
                      </span>
                    </div>
                    <p className="text-xs text-muted leading-relaxed line-clamp-2">{p.short_description}</p>
                    {isSdk5RuntimePlugin(p) && (
                      <div className="flex flex-wrap gap-1 pt-0.5">
                        {permissionLabels(p).length > 0 ? (
                          <>
                            {permissionLabels(p).slice(0, 2).map((label) => (
                              <span key={label} className="px-2 py-0.5 rounded-full bg-info-soft text-info text-xs">
                                {label}
                              </span>
                            ))}
                            {permissionLabels(p).length > 2 && (
                              <span className="px-2 py-0.5 rounded-full bg-soft text-muted text-xs">
                                +{permissionLabels(p).length - 2}
                              </span>
                            )}
                          </>
                        ) : (
                          <span className="px-2 py-0.5 rounded-full bg-soft text-muted text-xs">Без дополнительных разрешений SDK</span>
                        )}
                      </div>
                    )}
                  </div>

                  <div className="pt-2.5 border-t border-line/70 flex items-center justify-between gap-2 text-xs xl:border-t-0 xl:border-l xl:pl-4 xl:py-2 xl:flex-col xl:w-36 xl:*:max-w-full">
                    <span className="text-faint truncate">
                      {p.repo_builtin ? 'Официальный' : p.repo_name}
                    </span>
                    {p.update_available ? (
                      <span className="px-2 py-0.5 rounded-full bg-warn-soft text-warn font-medium shrink-0">
                        Обновление
                      </span>
                    ) : p.installed ? (
                      <span className="inline-flex items-center gap-1 text-ok font-medium shrink-0">
                        <Check className="w-3 h-3" />
                        Установлен
                      </span>
                    ) : (
                      <span className="text-muted group-hover:text-ink transition shrink-0">Открыть →</span>
                    )}
                  </div>
                </button>
              ))}
            </div>
          )
        ) : (
          <div className="space-y-4">
            {!readOnly && (
              <form onSubmit={handleAddRepo} className="bg-card border border-line rounded-2xl p-4 sm:p-5 space-y-3">
                <div>
                  <h3 className="text-sm font-semibold text-ink">Добавить сторонний репозиторий</h3>
                  <p className="text-xs text-muted mt-0.5">
                    Укажите прямую ссылку на файл <span className="font-mono text-ink">catalog.json</span> (например, с GitHub Raw).
                  </p>
                </div>
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    type="url"
                    required
                    value={repoUrl}
                    onChange={(e) => setRepoUrl(e.target.value)}
                    placeholder="https://raw.githubusercontent.com/user/repo/main/catalog.json"
                    className="flex-1 bg-paper border border-line rounded-lg px-3 py-2 text-xs font-mono text-ink placeholder-faint"
                  />
                  <button
                    type="submit"
                    disabled={addingRepo}
                    className="inline-flex items-center justify-center gap-1.5 bg-brand text-on-accent font-semibold text-xs px-4 py-2 rounded-lg btn-press disabled:opacity-50 shrink-0"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>{addingRepo ? 'Загрузка…' : 'Добавить'}</span>
                  </button>
                </div>
              </form>
            )}

            <div className="space-y-2.5">
              {repos.map((r) => (
                <div key={r.id} className="bg-card border border-line rounded-2xl p-4 flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-semibold text-ink">{r.name}</span>
                      {r.builtin && (
                        <span className="text-xs px-2 py-0.5 rounded-full bg-ok-soft text-ok">Официальный</span>
                      )}
                      <span className="text-xs font-mono text-faint">{r.plugin_count} плаг.</span>
                    </div>
                    {r.description && <p className="text-xs text-muted">{r.description}</p>}
                    {r.url && <p className="text-xs font-mono text-faint break-all">{r.url}</p>}
                    {r.last_error && <p className="text-xs text-bad">Ошибка обновления: {r.last_error}</p>}
                  </div>

                  {!readOnly && (
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={busyId === r.id}
                        onClick={() => handleSyncRepo(r)}
                        className="inline-flex items-center gap-1.5 bg-soft hover:bg-soft-2 border border-line text-ink text-xs px-3 py-1.5 rounded-lg transition disabled:opacity-50"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${busyId === r.id ? 'animate-spin' : ''}`} />
                        <span>Обновить</span>
                      </button>
                      {!r.builtin && (
                        <button
                          type="button"
                          disabled={busyId === r.id}
                          onClick={() => handleDeleteRepo(r)}
                          aria-label={`Удалить репозиторий ${r.name}`}
                          className="p-1.5 text-muted hover:text-bad bg-soft hover:bg-bad-soft border border-line rounded-lg transition disabled:opacity-50"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
