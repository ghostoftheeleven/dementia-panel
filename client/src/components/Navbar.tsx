import type { NavigationPrefs } from '../uiPreferences';
import React, { useState } from 'react';
import {
  Plus,
  Command,
  LogOut,
  KeyRound,
  Eye,
  Menu,
  X,
} from 'lucide-react';
import type { Server, Bridge, Subscriber, AdminUser, CatalogPluginItem } from '../types';
import { CORE_TABS, GUEST_CORE_TABS, OPERATOR_CORE_TABS, type AppTab, type CoreNavGroup, type CoreTabId } from '../navigation';
import { defaultPluginSection, getPluginIcon, getPluginMenu, type PluginSectionId } from '../plugins/menu';
import { PanelVersion } from './PanelVersion';
import { BrandMark } from './BrandMark';
import { InstallAppButton } from './InstallAppButton';
import { Inbox } from './Inbox';
import { ModalShell } from './ui/Modal';
import { SERVER_INDICATOR_DOT, SERVER_INDICATOR_LABEL, serverIndicator, serverReachable } from '../serverHealth';

export type { AppTab } from '../navigation';

/** ws — статусы приходят по WebSocket, poll — панель опрашивает сервер раз в 15 секунд */
export type LiveMode = 'ws' | 'poll';

interface NavbarProps {
  servers: Server[];
  bridges: Bridge[];
  subscribers: Subscriber[];
  user: AdminUser | null;
  /** Гостевой режим: без кнопок добавления, учётной записи и разделов настройки */
  readOnly?: boolean;
  navigation?: NavigationPrefs;
  live: LiveMode;
  activeTab: AppTab;
  selectedServerId?: number | null;
  /** Установленные плагины панели с метаданными из каталога */
  installedCatalogPlugins?: CatalogPluginItem[];
  activePluginId?: string | null;
  activePluginSection?: PluginSectionId | null;
  onSelectTab: (tab: AppTab) => void;
  onSelectServer?: (id: number | null) => void;
  onSelectPlugin?: (pluginId: string, section?: PluginSectionId | null) => void;
  /** Открыть палитру Ctrl+K / ⌘K (обработчик живёт в App, где есть вся навигация) */
  onOpenCommandPalette?: () => void;
  onAddServer: () => void;
  onAddSubscriber: () => void;
  onOpenAccount: () => void;
  onLogout: () => void;
  /** Основное содержимое справа от сайдбара (баннеры + <main>) */
  children?: React.ReactNode;
}

const serverStatusDot = (server: Server): string => SERVER_INDICATOR_DOT[serverIndicator(server)];
const serverStatusLabel = (server: Server): string => SERVER_INDICATOR_LABEL[serverIndicator(server)];

export const Navbar: React.FC<NavbarProps> = ({
  servers,
  bridges,
  subscribers,
  user,
  readOnly = false,
  navigation,
  live,
  activeTab,
  selectedServerId = null,
  installedCatalogPlugins = [],
  activePluginId = null,
  activePluginSection = null,
  onSelectTab,
  onSelectServer,
  onSelectPlugin,
  onOpenCommandPalette,
  onAddServer,
  onAddSubscriber,
  onOpenAccount,
  onLogout,
  children,
}) => {
  const isOperator = user?.role === 'operator';
  // Оператору доступна только рабочая область Сирены: остальные runtime-плагины сервер закрывает (auth.middleware.ts).
  const visibleCatalogPlugins = installedCatalogPlugins.filter((plugin) => !isOperator || plugin.id === 'sirena');
  const onlineCount = servers.filter(serverReachable).length;
  const vlessCount = servers.filter((s) => s.protocol === 'vless').length;
  const pluginUpdatesCount = visibleCatalogPlugins.filter((p) => p.installed && p.update_available).length;

  const coreTabs = CORE_TABS.filter(({ id }) =>
    readOnly ? GUEST_CORE_TABS.includes(id) : !isOperator || OPERATOR_CORE_TABS.includes(id)
  );
  const prefs = !readOnly && !isOperator ? navigation : undefined;
  if (prefs) {
    const rank = (id: CoreTabId) => prefs.pinned.includes(id) ? prefs.pinned.indexOf(id) : CORE_TABS.length;
    coreTabs.sort((a, b) => rank(a.id) - rank(b.id));
  }
  const shortcuts = prefs?.shortcuts ?? (isOperator || readOnly ? ['servers', 'plugins', 'events'] : ['overview', 'servers', 'operations']);
  const currentCore = coreTabs.find((t) => t.id === activeTab) ?? coreTabs[0] ?? CORE_TABS[0];
  const selectedServer = activeTab === 'servers' && selectedServerId !== null
    ? servers.find((s) => s.id === selectedServerId) ?? null
    : null;
  const activePlugin = activeTab === 'plugin' && activePluginId
    ? visibleCatalogPlugins.find((p) => p.id === activePluginId) ?? null
    : null;
  const activePluginMenu = activePlugin ? getPluginMenu(activePlugin, readOnly) : [];
  const currentPluginSectionItem = activePlugin
    ? activePluginMenu.find((m) => m.id === activePluginSection) ?? activePluginMenu[0] ?? null
    : null;

  const [menuOpen, setMenuOpen] = useState(false);

  const addAction = !readOnly && !isOperator && activeTab === 'servers'
    ? { label: 'Нода', onClick: onAddServer }
    : !readOnly && activeTab === 'plugin' && currentPluginSectionItem?.id === 'subscribers'
      ? { label: 'Пользователь', onClick: onAddSubscriber }
      : null;

  const liveTitle = live === 'ws' ? 'Статусы приходят по WebSocket мгновенно' : 'Статусы обновляются опросом раз в 15 секунд';

  const coreBadge = (id: CoreTabId): number | null => {
    if (id === 'servers' && servers.length > 0) return servers.length;
    if (id === 'plugins' && pluginUpdatesCount > 0) return pluginUpdatesCount;
    return null;
  };

  const pluginSectionBadge = (id: PluginSectionId): number | null => {
    if (id === 'subscribers' && subscribers.length > 0) return subscribers.length;
    if (id === 'bridges' && bridges.length > 0) return bridges.length;
    if (id === 'nodes' && vlessCount > 0) return vlessCount;
    return null;
  };

  const renderCoreGroup = (group: CoreNavGroup) => {
    const items = coreTabs.filter((t) => t.group === group);
    if (items.length === 0) return null;
    return (
      <div key={group}>
        <div className="px-2.5 mb-1.5 text-xs font-medium text-faint">
          {group}
        </div>
        <div className="space-y-0.5">
          {items.map(({ id, label, icon: Icon }) => {
            const active = activeTab === id && (id !== 'servers' || selectedServer === null);
            const badge = coreBadge(id);
            return (
              <React.Fragment key={id}>
                <button
                  onClick={() => {
                    onSelectTab(id);
                    if (id === 'servers') onSelectServer?.(null);
                  }}
                  aria-current={active ? 'page' : undefined}
                  className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-[13px] transition text-left ${
                    active
                      ? 'bg-soft text-ink font-medium'
                      : 'text-muted hover:text-ink hover:bg-soft/60'
                  }`}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-ink' : 'text-faint'}`} />
                    <span className="truncate">{label}</span>
                  </span>
                  {badge !== null && (
                    <span
                      title={id === 'plugins' ? `Доступны обновления плагинов: ${badge}` : undefined}
                      className={`text-xs font-mono tabular-nums shrink-0 ${
                        id === 'plugins'
                          ? 'px-1.5 py-0.5 rounded-md bg-info-soft text-info'
                          : 'text-faint'
                      }`}
                    >
                      {badge}
                    </span>
                  )}
                </button>

                {id === 'servers' && servers.length > 0 && (
                  <div className="ml-3.5 pl-2.5 border-l border-line space-y-0.5 my-1" aria-label="Подвкладки серверов">
                    {servers.map((s) => {
                      const srvActive = activeTab === 'servers' && selectedServerId === s.id;
                      const maxLoad = Math.max(s.metrics?.disk_percent ?? 0, s.metrics?.ram_percent ?? 0);
                      return (
                        <button
                          key={s.id}
                          data-guest-ok
                          onClick={() => {
                            onSelectTab('servers');
                            onSelectServer?.(s.id);
                          }}
                          aria-current={srvActive ? 'page' : undefined}
                          aria-label={`${s.name}: ${serverStatusLabel(s)}`}
                          className={`w-full flex items-center justify-between gap-2 px-2 py-1 rounded-md text-xs transition text-left ${
                            srvActive
                              ? 'bg-soft text-ink font-medium'
                              : 'text-muted hover:text-ink hover:bg-soft/60'
                          }`}
                        >
                          <span className="flex items-center gap-2 min-w-0">
                            <span aria-hidden="true" title={serverStatusLabel(s)} className={`w-1.5 h-1.5 rounded-full shrink-0 ${serverStatusDot(s)}`} />
                            <span className="truncate">{s.name}</span>
                          </span>
                          {maxLoad >= 90 && (
                            <span className="font-mono text-bad shrink-0">{Math.round(maxLoad)}%</span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
              </React.Fragment>
            );
          })}
        </div>
      </div>
    );
  };

  const sidebar = (
    <aside className="hidden lg:flex lg:w-60 shrink-0 flex-col bg-paper border-r border-line h-dvh sticky top-0 select-none">
      {/* Бренд и статус подключения */}
      <div className="px-4 pt-4 pb-3 space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <BrandMark className="w-7 h-7" />
            <div className="font-display font-semibold text-sm tracking-tight text-ink leading-none truncate">
              Dementia
            </div>
          </div>
          <div className="flex items-center gap-1.5 text-xs font-mono text-ok shrink-0" title={liveTitle}>
            <span className="w-1.5 h-1.5 rounded-full bg-ok" />
            <span>{live === 'ws' ? 'live' : '15с'}</span>
          </div>
        </div>
        {user && (
          <div className="pl-9 min-w-0">
            <PanelVersion canUpdate={!readOnly && !isOperator} />
          </div>
        )}
      </div>

      {onOpenCommandPalette && (
        <div className="px-3 pb-2">
          <button
            type="button"
            data-guest-ok
            onClick={onOpenCommandPalette}
            className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg border border-line bg-card/70 text-muted hover:text-ink hover:bg-soft transition text-left"
          >
            <span className="flex items-center gap-2 min-w-0">
              <Command className="w-3.5 h-3.5 text-faint shrink-0" />
              <span className="truncate text-xs">Быстрый переход</span>
            </span>
            <kbd className="font-mono text-xs text-faint shrink-0">⌘K</kbd>
          </button>
        </div>
      )}

      {/* Навигация: отдельно ядро панели, отдельно установленные плагины со своими меню */}
      <nav aria-label="Разделы панели" className="flex-1 overflow-y-auto px-3 py-2 space-y-5">
        {renderCoreGroup('Сеть')}

        {visibleCatalogPlugins.length > 0 && (
          <div aria-label="Установленные плагины">
            <div className="px-2.5 mb-1.5 text-xs font-medium text-faint">
              Плагины
            </div>
            <div className="space-y-0.5">
              {visibleCatalogPlugins.map((plugin) => {
                const Icon = getPluginIcon(plugin);
                const isPluginActive = activeTab === 'plugin' && activePluginId === plugin.id;
                const pluginMenu = getPluginMenu(plugin, readOnly);
                return (
                  <React.Fragment key={plugin.id}>
                    <button
                      data-guest-ok
                      onClick={() => onSelectPlugin?.(plugin.id, defaultPluginSection(plugin, readOnly))}
                      aria-current={isPluginActive && pluginMenu.length <= 1 ? 'page' : undefined}
                      className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-[13px] transition text-left ${
                        isPluginActive
                          ? 'bg-soft text-ink font-medium'
                          : 'text-muted hover:text-ink hover:bg-soft/60'
                      }`}
                    >
                      <span className="flex items-center gap-2.5 min-w-0">
                        <Icon className={`w-4 h-4 shrink-0 ${isPluginActive ? 'text-ink' : 'text-faint'}`} />
                        <span className="truncate">{plugin.name}</span>
                      </span>
                    </button>

                    {isPluginActive && pluginMenu.length > 1 && (
                      <div
                        className="ml-3.5 pl-2.5 border-l border-line space-y-0.5 my-1"
                        aria-label={`Подменю плагина ${plugin.name}`}
                      >
                        {pluginMenu.map((item) => {
                          const SubIcon = item.icon;
                          const subActive = currentPluginSectionItem?.id === item.id;
                          const badge = pluginSectionBadge(item.id);
                          return (
                            <button
                              key={item.id}
                              data-guest-ok
                              onClick={() => onSelectPlugin?.(plugin.id, item.id)}
                              aria-current={subActive ? 'page' : undefined}
                              className={`w-full flex items-center justify-between gap-2 px-2 py-1 rounded-md text-xs transition text-left ${
                                subActive
                                  ? 'bg-soft text-ink font-medium'
                                  : 'text-muted hover:text-ink hover:bg-soft/60'
                              }`}
                            >
                              <span className="flex items-center gap-2 min-w-0">
                                <SubIcon className={`w-3.5 h-3.5 shrink-0 ${subActive ? 'text-ink' : 'text-faint'}`} />
                                <span className="truncate">{item.label}</span>
                              </span>
                              {badge !== null && (
                                <span className="font-mono text-faint shrink-0">{badge}</span>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </React.Fragment>
                );
              })}
            </div>
          </div>
        )}

        {renderCoreGroup('Система')}
      </nav>

      {/* Компактная сводка панели + учётная запись */}
      <div className="p-3 border-t border-line space-y-3">
        <div className="grid grid-cols-2 gap-1.5" aria-label="Сводка панели">
          {([
            ['Серверы', `${onlineCount}/${servers.length}`],
            ['Плагины', String(visibleCatalogPlugins.length)],
          ] as const).map(([label, value]) => (
            <div key={label} className="bg-card/70 border border-line/70 rounded-lg px-2.5 py-1.5 min-w-0">
              <div className="text-xs text-faint truncate">{label}</div>
              <div className="font-mono font-medium text-xs text-ink truncate mt-0.5">{value}</div>
            </div>
          ))}
        </div>

        {user && (
          <div className="space-y-1.5">
            <InstallAppButton wide />
            <div className="flex items-center gap-1.5">
              {!readOnly && !isOperator && (
                <button
                  onClick={onOpenAccount}
                  title={`Учётная запись «${user.username}»: сменить логин или пароль`}
                  className="flex-1 min-w-0 flex items-center gap-2 px-2.5 py-1.5 text-muted hover:text-ink bg-card/60 hover:bg-soft border border-line rounded-lg transition text-left"
                >
                  <KeyRound className="w-3.5 h-3.5 shrink-0 text-faint" />
                  <span className="truncate text-xs font-mono">{user.username}</span>
                </button>
              )}
              <button
                onClick={onLogout}
                aria-label="Выйти из панели"
                title="Выйти из панели"
                className={`${readOnly ? 'flex-1 justify-center gap-2 px-2.5 py-1.5 text-xs' : 'p-1.5'} flex items-center text-muted hover:text-bad bg-card/60 hover:bg-soft border border-line rounded-lg transition shrink-0`}
              >
                <LogOut className="w-4 h-4" />
                {readOnly && <span>Выйти</span>}
              </button>
            </div>
          </div>
        )}
      </div>
    </aside>
  );

  const header = (
    <header className="bg-page/85 backdrop-blur-md sticky top-0 z-30 border-b border-line pt-safe">
      <div className="max-w-[1440px] mx-auto px-4 sm:px-6 h-14 flex items-center gap-3">
        {/* Телефон и планшет: кнопка бокового меню */}
        {user && (
          <button
            onClick={() => setMenuOpen(true)}
            aria-label="Меню разделов"
            aria-expanded={menuOpen}
            data-guest-ok
            className="lg:hidden -ml-1 p-2 rounded-lg text-ink hover:bg-soft border border-line"
          >
            <Menu className="w-5 h-5" />
          </button>
        )}

        {/* Узкий экран: бренд и текущий раздел / хлебные крошки */}
        <div className="flex lg:hidden items-center gap-2 min-w-0">
          <BrandMark className="w-6 h-6" />
          <div className="min-w-0 flex items-center gap-1.5">
            {selectedServer ? (
              <>
                <button
                  type="button"
                  data-guest-ok
                  onClick={() => onSelectServer?.(null)}
                  className="text-xs text-muted hover:text-ink shrink-0"
                >
                  Серверы
                </button>
                <span className="text-xs text-faint">/</span>
                <span className="text-sm font-semibold text-ink truncate">{selectedServer.name}</span>
              </>
            ) : activePlugin ? (
              <span className="text-sm font-semibold text-ink truncate">{activePlugin.name}</span>
            ) : (
              <div className="text-sm font-semibold text-ink truncate leading-tight">{currentCore.label}</div>
            )}
          </div>
        </div>

        {/* Широкий экран: название раздела или хлебные крошки */}
        <div className="hidden lg:flex items-center gap-2.5 min-w-0">
          {selectedServer ? (
            <>
              <button
                type="button"
                data-guest-ok
                onClick={() => onSelectServer?.(null)}
                className="text-sm text-muted hover:text-ink transition shrink-0"
              >
                Серверы
              </button>
              <span className="text-sm text-faint">/</span>
              <h1 className="text-sm font-semibold text-ink tracking-tight truncate">{selectedServer.name}</h1>
            </>
          ) : activePlugin ? (
            <>
              <h1 className="text-sm font-semibold text-ink tracking-tight truncate">{activePlugin.name}</h1>
              {currentPluginSectionItem && activePluginMenu.length > 1 && (
                <>
                  <span className="text-sm text-faint">/</span>
                  <span className="text-sm text-muted truncate">{currentPluginSectionItem.label}</span>
                </>
              )}
            </>
          ) : (
            <>
              <h1 className="text-sm font-semibold text-ink tracking-tight truncate">{currentCore.label}</h1>
              {servers.length > 0 && (
                <span className="text-xs font-mono text-faint">
                  {onlineCount}/{servers.length} нод
                </span>
              )}
            </>
          )}
        </div>

        <div className="flex-1" />

        {/* Главное действие раздела */}
        <div className="flex items-center gap-2 shrink-0">
          {user?.role === 'admin' && !readOnly && children !== undefined && <Inbox key={user.id} owner={String(user.id)} />}
          {user && readOnly && (
            <span title="Гостевой доступ: только просмотр" className="flex items-center gap-1.5 px-2.5 py-1.5 text-info bg-info-soft rounded-lg text-xs font-medium">
              <Eye className="w-4 h-4" />
              <span className="hidden sm:inline">Гость</span>
            </span>
          )}

          {addAction && (
            <button
              onClick={addAction.onClick}
              aria-label={`Добавить: ${addAction.label}`}
              className="flex items-center gap-1.5 bg-brand text-on-accent font-semibold text-xs sm:text-sm px-3 sm:px-3.5 py-2 rounded-lg btn-press"
            >
              <Plus className="w-4 h-4" />
              <span className="hidden sm:inline">{addAction.label}</span>
            </button>
          )}
        </div>
      </div>
    </header>
  );

  const drawer = menuOpen && user && (
    <ModalShell label="Меню разделов" variant="drawer" onClose={() => setMenuOpen(false)}>
      <div className="w-[min(20rem,86vw)] h-full bg-paper border-r border-line flex flex-col pt-safe animate-in slide-in-from-left duration-200">
        <div className="flex items-center gap-3 px-4 py-3 border-b border-line">
          <BrandMark className="w-7 h-7" />
          <div className="min-w-0 flex-1">
            <div className="font-display font-semibold text-sm text-ink leading-none">
              Dementia
            </div>
            <PanelVersion canUpdate={!readOnly && !isOperator} />
          </div>
          <button onClick={() => setMenuOpen(false)} aria-label="Закрыть меню" data-guest-ok className="p-2 rounded-lg text-muted hover:text-ink hover:bg-soft border border-line">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-3 py-3 space-y-3">
          {onOpenCommandPalette && (
            <button
              type="button"
              data-guest-ok
              onClick={() => {
                setMenuOpen(false);
                onOpenCommandPalette();
              }}
              className="w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-lg border border-line bg-card text-muted hover:text-ink hover:bg-soft transition text-left"
            >
              <span className="flex items-center gap-2.5 min-w-0">
                <Command className="w-4 h-4 text-faint shrink-0" />
                <span className="truncate text-sm font-medium">Быстрый переход</span>
              </span>
              <kbd className="font-mono text-xs text-faint shrink-0">⌘K</kbd>
            </button>
          )}

          <div className="grid grid-cols-2 gap-1.5" aria-label="Сводка панели">
            {([
              ['Серверы', `${onlineCount}/${servers.length}`, 'Серверы в сети'],
              ['Плагины', String(visibleCatalogPlugins.length), 'Установленные плагины'],
            ] as const).map(([label, value, title]) => (
              <div key={label} title={title} className="bg-card border border-line rounded-lg px-2.5 py-1.5 min-w-0">
                <div className="text-xs font-mono text-faint truncate">{label}</div>
                <div className="font-mono font-semibold text-sm text-ink truncate">{value}</div>
              </div>
            ))}
          </div>

          <nav aria-label="Разделы панели (меню)" className="space-y-1">
            {coreTabs.map(({ id, label, icon: Icon }) => {
              const active = activeTab === id && (id !== 'servers' || selectedServer === null);
              return (
                <button
                  key={id}
                  data-guest-ok
                  onClick={() => {
                    onSelectTab(id);
                    if (id === 'servers') onSelectServer?.(null);
                    setMenuOpen(false);
                  }}
                  aria-current={active ? 'page' : undefined}
                  className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium text-left transition ${
                    active ? 'bg-soft text-ink' : 'text-muted hover:text-ink hover:bg-soft/60'
                  }`}
                >
                  <Icon className={`w-4 h-4 ${active ? 'text-ink' : 'text-faint'}`} />
                  <span>{label}</span>
                </button>
              );
            })}
          </nav>

          {visibleCatalogPlugins.length > 0 && (
            <div className="pt-2 border-t border-line space-y-1" aria-label="Плагины (меню)">
              <div className="px-3 text-xs font-medium text-faint">Плагины</div>
              {visibleCatalogPlugins.map((plugin) => {
                const Icon = getPluginIcon(plugin);
                const isPluginActive = activeTab === 'plugin' && activePluginId === plugin.id;
                return (
                  <button
                    key={plugin.id}
                    data-guest-ok
                    onClick={() => {
                      onSelectPlugin?.(plugin.id, defaultPluginSection(plugin, readOnly));
                      setMenuOpen(false);
                    }}
                    aria-current={isPluginActive ? 'page' : undefined}
                    className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium text-left transition ${
                      isPluginActive ? 'bg-soft text-ink' : 'text-muted hover:text-ink hover:bg-soft/60'
                    }`}
                  >
                    <Icon className={`w-4 h-4 ${isPluginActive ? 'text-ink' : 'text-faint'}`} />
                    <span className="truncate">{plugin.name}</span>
                  </button>
                );
              })}
            </div>
          )}

          {servers.length > 0 && (
            <div className="pt-2 border-t border-line space-y-1">
              <div className="px-3 text-xs font-medium text-faint">Ноды</div>
              {servers.map((s) => {
                const srvActive = activeTab === 'servers' && selectedServerId === s.id;
                return (
                  <button
                    key={s.id}
                    data-guest-ok
                    onClick={() => {
                      onSelectTab('servers');
                      onSelectServer?.(s.id);
                      setMenuOpen(false);
                    }}
                    aria-current={srvActive ? 'page' : undefined}
                    aria-label={`${s.name}: ${serverStatusLabel(s)}`}
                    className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs text-left transition ${
                      srvActive ? 'bg-soft text-ink font-medium' : 'text-muted hover:text-ink hover:bg-soft/60'
                    }`}
                  >
                    <span aria-hidden="true" title={serverStatusLabel(s)} className={`w-1.5 h-1.5 rounded-full shrink-0 ${serverStatusDot(s)}`} />
                    <span className="truncate">{s.name}</span>
                  </button>
                );
              })}
            </div>
          )}

          <div className="flex items-center gap-1.5 px-3 text-xs font-mono text-ok" title={liveTitle}>
            <span className="w-1.5 h-1.5 rounded-full bg-ok" />
            {live === 'ws' ? 'LIVE' : 'LIVE · 15 с'}
          </div>
        </div>

        <div className="border-t border-line p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] space-y-2">
          <InstallAppButton wide />
          {!readOnly && !isOperator && (
            <button
              onClick={() => {
                setMenuOpen(false);
                onOpenAccount();
              }}
              className="w-full flex items-center gap-2.5 px-3 py-2.5 text-ink bg-card border border-line rounded-lg hover:bg-soft transition text-sm"
            >
              <KeyRound className="w-4 h-4 text-muted" />
              <span className="truncate font-mono">Учётная запись {user.username}</span>
            </button>
          )}
          <button
            data-guest-ok
            onClick={() => {
              setMenuOpen(false);
              onLogout();
            }}
            className="w-full flex items-center justify-center gap-2 px-3 py-2.5 text-bad bg-bad-soft border border-line rounded-lg hover:bg-bad hover:text-on-accent transition text-sm font-medium"
          >
            <LogOut className="w-4 h-4" />
            <span>Выйти</span>
          </button>
        </div>
      </div>
    </ModalShell>
  );

  if (children !== undefined) {
    return (
      <div className="min-h-dvh bg-page text-ink flex flex-col lg:flex-row font-sans">
        {sidebar}
        <div className="flex-1 min-w-0 flex flex-col pb-[calc(3.75rem+env(safe-area-inset-bottom))] lg:pb-0">
          {header}
          {children}
        </div>
        <nav aria-label="Быстрые разделы" className="lg:hidden fixed inset-x-0 bottom-0 z-30 flex border-t border-line bg-paper pb-[env(safe-area-inset-bottom)] text-xs">
          {shortcuts.flatMap(id => coreTabs.filter(tab => tab.id === id))
            .map(({ id, label, icon: Icon }) => <button key={id} data-guest-ok aria-current={activeTab === id ? 'page' : undefined}
              className="min-w-0 flex-1 flex flex-col gap-1 items-center justify-center min-h-14 text-muted aria-[current=page]:text-ink"
              onClick={() => { onSelectTab(id); if (id === 'servers') onSelectServer?.(null); }}>
              <Icon size={17} /><span className="max-w-full truncate">{id === 'plugins' ? 'Каталог' : label}</span>
            </button>)}
          <button data-guest-ok className="min-w-0 flex-1 flex flex-col gap-1 items-center justify-center min-h-14 text-muted" onClick={() => setMenuOpen(true)}>
            <Menu size={17} />Ещё
          </button>
        </nav>
        {drawer}
      </div>
    );
  }

  return (
    <>
      {sidebar}
      {header}
      {drawer}
    </>
  );
};
