import React, { useState } from 'react';
import { Plus, Server as ServerIcon, Users, LogOut, KeyRound, Lock, Palette, Handshake, Waypoints, ScrollText, BookOpen, Eye, Menu, X, CreditCard, Puzzle } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { Server, Bridge, Subscriber, AdminUser } from '../types';
import { PanelVersion } from './PanelVersion';
import { BrandMark } from './BrandMark';
import { formatBytes } from '../utils';
import { InstallAppButton } from './InstallAppButton';
import { ModalShell } from './ui/Modal';

export type AppTab = 'servers' | 'bridges' | 'providers' | 'subscribers' | 'subscription' | 'partners' | 'plugins' | 'events' | 'security' | 'docs';

/** ws — статусы приходят по WebSocket, poll — панель опрашивает сервер раз в 15 секунд */
export type LiveMode = 'ws' | 'poll';

interface NavbarProps {
  servers: Server[];
  bridges: Bridge[];
  subscribers: Subscriber[];
  user: AdminUser | null;
  /** Гостевой режим: без кнопок добавления, учётной записи и разделов настройки */
  readOnly?: boolean;
  live: LiveMode;
  activeTab: AppTab;
  selectedServerId?: number | null;
  /** Список активных плагинов; если не передан, видны все разделы */
  installedPlugins?: string[];
  onSelectTab: (tab: AppTab) => void;
  onSelectServer?: (id: number | null) => void;
  onAddServer: () => void;
  onAddSubscriber: () => void;
  onOpenAccount: () => void;
  onLogout: () => void;
  /** Основное содержимое справа от сайдбара (баннеры + <main>) */
  children?: React.ReactNode;
}

type NavGroup = 'Сеть' | 'Доступ' | 'Система';

const TABS: { id: AppTab; label: string; group: NavGroup; icon: LucideIcon; requiresVpn?: boolean }[] = [
  { id: 'servers', label: 'Серверы', group: 'Сеть', icon: ServerIcon },
  { id: 'bridges', label: 'Мосты', group: 'Сеть', icon: Waypoints, requiresVpn: true },
  { id: 'providers', label: 'Провайдеры', group: 'Сеть', icon: CreditCard },
  { id: 'subscribers', label: 'Пользователи и подписки', group: 'Доступ', icon: Users, requiresVpn: true },
  { id: 'subscription', label: 'Оформление подписки', group: 'Доступ', icon: Palette, requiresVpn: true },
  { id: 'partners', label: 'Партнёры', group: 'Доступ', icon: Handshake, requiresVpn: true },
  { id: 'plugins', label: 'Плагины', group: 'Система', icon: Puzzle },
  { id: 'events', label: 'События', group: 'Система', icon: ScrollText },
  { id: 'security', label: 'Безопасность', group: 'Система', icon: Lock },
  { id: 'docs', label: 'Документация', group: 'Система', icon: BookOpen },
];

const NAV_GROUPS: NavGroup[] = ['Сеть', 'Доступ', 'Система'];

/** Разделы, доступные гостю (настройки подписки и безопасности скрыты) */
const GUEST_TABS: AppTab[] = ['servers', 'bridges', 'subscribers', 'partners', 'plugins', 'events', 'docs'];

const serverStatusDot = (status: Server['status']): string => {
  if (status === 'online') return 'bg-ok';
  if (status === 'installing') return 'bg-warn animate-pulse';
  if (status === 'error' || status === 'offline') return 'bg-bad';
  return 'bg-faint';
};

export const Navbar: React.FC<NavbarProps> = ({
  servers,
  bridges,
  subscribers,
  user,
  readOnly = false,
  live,
  activeTab,
  selectedServerId = null,
  installedPlugins,
  onSelectTab,
  onSelectServer,
  onAddServer,
  onAddSubscriber,
  onOpenAccount,
  onLogout,
  children,
}) => {
  const onlineCount = servers.filter((s) => s.status === 'online').length;
  const activeClients = servers.reduce((acc, s) => acc + (s.active_client_count || 0), 0);
  const bridgesOnline = bridges.filter((b) => b.status === 'online').length;
  const traffic = subscribers.reduce((acc, s) => acc + (s.traffic_used || 0), 0);

  const hasVpn =
    installedPlugins === undefined ||
    installedPlugins.includes('amneziawg') ||
    installedPlugins.includes('vless-reality');
  const tabs = TABS.filter(({ id, requiresVpn }) => (!readOnly || GUEST_TABS.includes(id)) && (!requiresVpn || hasVpn));
  const current = TABS.find((t) => t.id === activeTab) ?? TABS[0];
  const selectedServer = activeTab === 'servers' && selectedServerId !== null
    ? servers.find((s) => s.id === selectedServerId) ?? null
    : null;
  const [menuOpen, setMenuOpen] = useState(false);
  const addAction = !readOnly && activeTab === 'servers'
    ? { label: 'Нода', onClick: onAddServer }
    : !readOnly && activeTab === 'subscribers'
      ? { label: 'Пользователь', onClick: onAddSubscriber }
      : null;
  const liveTitle = live === 'ws' ? 'Статусы приходят по WebSocket мгновенно' : 'Статусы обновляются опросом раз в 15 секунд';

  const countBadge = (id: AppTab): number | null => {
    if (id === 'servers' && servers.length > 0) return servers.length;
    if (id === 'bridges' && bridges.length > 0) return bridges.length;
    if (id === 'subscribers' && subscribers.length > 0) return subscribers.length;
    return null;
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
            <PanelVersion canUpdate={!readOnly} />
          </div>
        )}
      </div>

      {/* Сгруппированная навигация */}
      <nav aria-label="Разделы панели" className="flex-1 overflow-y-auto px-3 py-2 space-y-5">
        {NAV_GROUPS.map((group) => {
          const items = tabs.filter((t) => t.group === group);
          if (items.length === 0) return null;
          return (
            <div key={group}>
              <div className="px-2.5 mb-1.5 text-xs font-medium text-faint">
                {group}
              </div>
              <div className="space-y-0.5">
                {items.map(({ id, label, icon: Icon }) => {
                  const active = activeTab === id && (id !== 'servers' || selectedServer === null);
                  const badge = countBadge(id);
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
                          <span className="text-xs font-mono text-faint shrink-0">{badge}</span>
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
                                className={`w-full flex items-center justify-between gap-2 px-2 py-1 rounded-md text-xs transition text-left ${
                                  srvActive
                                    ? 'bg-soft text-ink font-medium'
                                    : 'text-muted hover:text-ink hover:bg-soft/60'
                                }`}
                              >
                                <span className="flex items-center gap-2 min-w-0">
                                  <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${serverStatusDot(s.status)}`} />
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
        })}
      </nav>

      {/* Компактная сводка сети + учётная запись */}
      <div className="p-3 border-t border-line space-y-3">
        <div className="grid grid-cols-2 gap-1.5" aria-label="Сводка сети">
          {([
            ['Ноды', `${onlineCount}/${servers.length}`],
            ['Пиры', String(activeClients)],
            ['Мосты', `${bridgesOnline}/${bridges.length}`],
            ['Трафик', formatBytes(traffic)],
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
              {!readOnly && (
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

        {/* Узкий экран: бренд и текущий раздел / хлебные крошки сервера */}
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
            ) : (
              <div className="text-sm font-semibold text-ink truncate leading-tight">{current.label}</div>
            )}
          </div>
        </div>

        {/* Широкий экран: название раздела или хлебные крошки сервера */}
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
          ) : (
            <>
              <h1 className="text-sm font-semibold text-ink tracking-tight truncate">{current.label}</h1>
              {servers.length > 0 && (
                <span className="text-xs font-mono text-faint">
                  {onlineCount}/{servers.length} нод · {activeClients} пиров
                </span>
              )}
            </>
          )}
        </div>

        <div className="flex-1" />

        {/* Главное действие раздела */}
        <div className="flex items-center gap-2 shrink-0">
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
            <PanelVersion canUpdate={!readOnly} />
          </div>
          <button onClick={() => setMenuOpen(false)} aria-label="Закрыть меню" data-guest-ok className="p-2 rounded-lg text-muted hover:text-ink hover:bg-soft border border-line">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-3 py-3 space-y-3">
          <div className="grid grid-cols-4 gap-1.5" aria-label="Сводка сети">
            {([
              ['Ноды', `${onlineCount}/${servers.length}`, 'Ноды в сети'],
              ['Пиры', activeClients, 'Пиры онлайн'],
              ['Мосты', `${bridgesOnline}/${bridges.length}`, 'Мосты в работе'],
              ['Трафик', formatBytes(traffic), 'Трафик пользователей'],
            ] as const).map(([label, value, title]) => (
              <div key={label} title={title} className="bg-card border border-line rounded-lg px-2 py-1.5 min-w-0">
                <div className="text-xs font-mono text-faint truncate">{label}</div>
                <div className="font-mono font-semibold text-sm text-ink truncate">{value}</div>
              </div>
            ))}
          </div>

          <nav aria-label="Разделы панели (меню)" className="space-y-1">
            {tabs.map(({ id, label, icon: Icon }) => {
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
                    className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs text-left transition ${
                      srvActive ? 'bg-soft text-ink font-medium' : 'text-muted hover:text-ink hover:bg-soft/60'
                    }`}
                  >
                    <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${serverStatusDot(s.status)}`} />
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
          {!readOnly && (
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
        <div className="flex-1 min-w-0 flex flex-col">
          {header}
          {children}
        </div>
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
