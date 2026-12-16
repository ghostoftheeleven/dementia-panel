import { navigationFor, type NavigationPrefs } from './uiPreferences';
import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Navbar, type AppTab } from './components/Navbar';
import { ServersView } from './components/ServersView';
import { AddServerModal } from './components/AddServerModal';
import { InstallLogsModal } from './components/InstallLogsModal';
import { AwgParamsModal } from './components/AwgParamsModal';
import { VlessParamsModal } from './components/VlessParamsModal';
import { AddClientModal } from './components/AddClientModal';
import { AddSubscriberModal } from './components/AddSubscriberModal';
import { SubscriptionModal } from './components/SubscriptionModal';
import { AccountModal } from './components/AccountModal';
import { QrCodeModal } from './components/QrCodeModal';
import { LoginView } from './components/LoginView';
import { CommandPalette } from './components/CommandPalette';
import { useGuestLock } from './guestLock';
import { useCommandPaletteShortcut } from './hooks/useCommandPaletteShortcut';
import { useFeedback } from './components/ui/feedback-context';
import type { Server, Client, Subscriber, QrCodeData, AdminUser } from './types';
import { api, getToken } from './api';
import { usePanelData } from './hooks/usePanelData';
import { useHashRoute } from './hooks/useHashRoute';
import { guestCanOpenTab, operatorCanOpenTab } from './navigation';
import { parseHashRoute } from './routing';
import { ShieldCheck, Plus, Terminal, Zap, Sparkles, AlertTriangle, Eye, WifiOff } from 'lucide-react';
import { ConnectionLost } from './components/ConnectionLost';

import { defaultPluginSection, type PluginSectionId } from './plugins/menu';

const SecurityView = React.lazy(() => import('./components/SecurityView').then((m) => ({ default: m.SecurityView })));
const OverviewView = React.lazy(() => import('./components/OverviewView'));
const ProvidersView = React.lazy(() => import('./components/ProvidersView').then((m) => ({ default: m.ProvidersView })));
const UptimeView = React.lazy(() => import('./components/UptimeView').then((m) => ({ default: m.UptimeView })));
const OperationsView = React.lazy(() => import('./components/OperationsView'));
const EventsView = React.lazy(() => import('./components/EventsView').then((m) => ({ default: m.EventsView })));
const PluginsView = React.lazy(() => import('./components/PluginsView').then((m) => ({ default: m.PluginsView })));
const PluginWorkspaceView = React.lazy(() => import('./components/PluginWorkspaceView').then((m) => ({ default: m.PluginWorkspaceView })));
const DocumentationView = React.lazy(() => import('./components/DocumentationView').then((m) => ({ default: m.DocumentationView })));

type Session = { kind: 'user'; user: AdminUser } | { kind: 'lost' } | { kind: 'anonymous' };

/** Проверка сессии: 401 стирает токен (api/client.ts), поэтому «токен остался» значит, что запрос не дошёл до панели (сеть, перезапуск) */
async function resolveSession(): Promise<Session> {
  try {
    const res = await api.me();
    return { kind: 'user', user: res.user };
  } catch {
    return getToken() ? { kind: 'lost' } : { kind: 'anonymous' };
  }
}

export const App: React.FC = () => {
  const { toast } = useFeedback();
  const [user, setUser] = useState<AdminUser | null>(null);
  const [authChecking, setAuthChecking] = useState(true);
  // Сессия есть, но сервер недоступен (сеть, перезапуск панели): не показываем форму входа и не стираем токен
  const [connectionLost, setConnectionLost] = useState(false);

  const [openedRoot] = useState(() => !window.location.hash);
  const [initialRoute] = useState(() => parseHashRoute(window.location.hash || '#/overview'));
  const [activeTab, setActiveTab] = useState<AppTab>(initialRoute.activeTab);
  const [activePluginId, setActivePluginId] = useState<string | null>(initialRoute.activePluginId);
  const [activePluginSection, setActivePluginSection] = useState<PluginSectionId | null>(initialRoute.activePluginSection);
  const [catalogFocusPluginId, setCatalogFocusPluginId] = useState<string | null>(initialRoute.catalogFocusPluginId);
  const [isCommandPaletteOpen, setIsCommandPaletteOpen] = useState(false);

  // Modals state
  const [isAddServerOpen, setIsAddServerOpen] = useState(false);
  const [installModalServer, setInstallModalServer] = useState<Server | null>(null);
  const [paramsModalServer, setParamsModalServer] = useState<Server | null>(null);
  const [isAddClientOpen, setIsAddClientOpen] = useState(false);
  const [qrModalClientId, setQrModalClientId] = useState<number | null>(null);
  const [qrData, setQrData] = useState<QrCodeData | null>(null);

  // Subscriber modals
  const [isAddSubscriberOpen, setIsAddSubscriberOpen] = useState(false);
  const [editingSubscriber, setEditingSubscriber] = useState<Subscriber | null>(null);
  const [subscriptionModalSubId, setSubscriptionModalSubId] = useState<number | null>(null);
  const [editingServer, setEditingServer] = useState<Server | null>(null);
  const [isAccountOpen, setIsAccountOpen] = useState(false);
  // Гость видит панель, но не меняет её: кнопки и поля внутри <main> блокируются (сервер всё равно отклонит запись)
  const isGuest = user?.role === 'guest';
  const isOperator = user?.role === 'operator';
  const {
    servers,
    setServers,
    selectedServerId,
    setSelectedServerId,
    clients,
    setClients,
    subscribers,
    setSubscribers,
    bridges,
    installedPlugins,
    catalogPlugins,
    loading,
    offline,
    resourceErrors = {},
    publicUrl,
    setPublicUrl,
    setSubscriptionUrl,
    subscriptionBase,
    panelIpChange,
    migrationState,
    live,
    loadData,
    refresh,
  } = usePanelData({ user, isGuest, initialSelectedServerId: initialRoute.selectedServerId });

  useHashRoute({
    activeTab,
    selectedServerId,
    activePluginId,
    activePluginSection,
    catalogFocusPluginId,
  }, {
    setActiveTab,
    setSelectedServerId,
    setActivePluginId,
    setActivePluginSection,
    setCatalogFocusPluginId,
    resetClients: () => setClients([]),
  });

  // Deep link не обходит гостевое меню: закрытые разделы ядра заменяются общим обзором серверов.
  useEffect(() => {
    if ((isGuest && !guestCanOpenTab(activeTab)) || (isOperator && !operatorCanOpenTab(activeTab, activePluginId))) setActiveTab('servers');
  }, [isGuest, isOperator, activeTab, activePluginId]);

  // Выход, 401 или смена пользователя/роли: закрываем все модальные окна и стираем выбор прежней сессии
  // (QR-коды, открытые карточки клиентов и серверов не должны показаться следующему пользователю вкладки).
  const identity = user ? `${user.id}:${user.role}` : null;
  const [navState, setNavState] = useState<{ owner: string; value: NavigationPrefs } | null>(null);
  const navigation = identity && user?.role === 'admin'
    ? (navState?.owner === identity ? navState.value : navigationFor(identity)) : undefined;
  const prevIdentityRef = useRef<string | null>(identity);
  const hadSessionIdentityRef = useRef(Boolean(identity));
  useEffect(() => {
    if (prevIdentityRef.current === identity) return;
    const hadSessionIdentity = hadSessionIdentityRef.current;
    if (identity) hadSessionIdentityRef.current = true;
    prevIdentityRef.current = identity;
    if (!hadSessionIdentity) {
      if (openedRoot && identity && user?.role === 'admin' && window.location.hash === '#/overview') {
        const start = navigationFor(identity).start;
        if (start !== 'overview') {
          window.history.replaceState(null, '', '#/' + start);
          setActiveTab(start);
        }
      }
      return;
    }
    setIsAddServerOpen(false);
    setInstallModalServer(null);
    setParamsModalServer(null);
    setIsAddClientOpen(false);
    setQrModalClientId(null);
    setQrData(null);
    setIsAddSubscriberOpen(false);
    setEditingSubscriber(null);
    setSubscriptionModalSubId(null);
    setEditingServer(null);
    setIsAccountOpen(false);
    setActivePluginId(null);
    setActivePluginSection(null);
    setCatalogFocusPluginId(null);
    setIsCommandPaletteOpen(false);
    setActiveTab('servers');
    // Все перечисленные выше состояния — стабильные сеттеры useState, зависимостей не требуется
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [identity]);

  const mainRef = useRef<HTMLElement>(null);
  useGuestLock(isGuest, mainRef);

  // Результат проверки применяется отдельно от самой проверки: состояние меняется только в ответе, а не в теле эффекта
  const applySession = useCallback((session: Session) => {
    if (session.kind === 'user') setUser(session.user);
    else if (session.kind === 'anonymous') setUser(null);
    setConnectionLost(session.kind === 'lost');
    setAuthChecking(false);
  }, []);
  const checkAuth = useCallback(() => resolveSession().then(applySession), [applySession]);

  useEffect(() => {
    checkAuth();

    const handleUnauthorized = () => {
      setUser(null);
    };
    window.addEventListener('auth_unauthorized', handleUnauthorized);
    return () => window.removeEventListener('auth_unauthorized', handleUnauthorized);
  }, [checkAuth]);

  useCommandPaletteShortcut(Boolean(user), () => setIsCommandPaletteOpen(true));

  if (authChecking) {
    return (
      <div className="min-h-dvh bg-page flex items-center justify-center text-faint text-sm">
        Загрузка панели...
      </div>
    );
  }

  if (connectionLost) {
    return <ConnectionLost onRetry={checkAuth} />;
  }

  if (!user) {
    return <LoginView onLoginSuccess={(loggedInUser) => setUser(loggedInUser)} />;
  }

  const selectedServer = servers.find((s) => s.id === selectedServerId) || null;
  const subscriptionModalSub = subscribers.find((s) => s.id === subscriptionModalSubId) || null;
  const installedCatalogPlugins = catalogPlugins.filter((p) => installedPlugins.includes(p.id));
  const activePlugin = activePluginId && (!isOperator || activePluginId === 'sirena')
    ? installedCatalogPlugins.find((p) => p.id === activePluginId) ?? null
    : null;

  const openPlugin = (pluginId: string, section?: PluginSectionId | null) => {
    if (isOperator && pluginId !== 'sirena') return;
    const target = installedCatalogPlugins.find((p) => p.id === pluginId);
    setActivePluginId(pluginId);
    setActivePluginSection(section ?? (target ? defaultPluginSection(target, isGuest) : null));
    setActiveTab('plugin');
  };

  // Новая нода добавляется в панель как чистый сервер с базовым мониторингом; установка протоколов и сервисов — через меню плагинов
  const handleServerAdded = (newServer: Server) => {
    setServers((prev) => [newServer, ...prev]);
    setSelectedServerId(newServer.id);
    toast(`Сервер «${newServer.name}» добавлен. Установить протоколы и сервисы можно через меню плагинов.`, 'success');
  };

  const handleShowQr = async (clientId: number) => {
    try {
      const data = await api.getClientQr(clientId);
      setQrData(data);
      setQrModalClientId(clientId);
    } catch (err: any) {
      toast(err.message, 'error');
    }
  };

  const handleClientAdded = (newClient: Client) => {
    setClients((prev) => [newClient, ...prev]);
    setServers((prev) =>
      prev.map((s) =>
        s.id === newClient.server_id
          ? { ...s, client_count: (s.client_count || 0) + 1, active_client_count: (s.active_client_count || 0) + 1 }
          : s
      )
    );
    // Конфигурации ещё нет, пока панель владельца не выдала IP клиенту на ноде партнёра (сервер ответил бы 409)
    if (!newClient.pending && !newClient.external && !newClient.partner_id) handleShowQr(newClient.id);
  };

  const handleClientUpdated = (updated: Client) => {
    setClients((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
  };

  const handleClientDeleted = (clientId: number) => {
    setClients((prev) => prev.filter((c) => c.id !== clientId));
    setServers((prev) =>
      prev.map((s) =>
        s.id === selectedServerId
          ? { ...s, client_count: Math.max(0, (s.client_count || 1) - 1) }
          : s
      )
    );
  };

  const handleServerDeleted = (id: number) => {
    setServers((prev) => prev.filter((s) => s.id !== id));
    // Если удалили открытую ноду — возвращаемся к обзору серверов
    setSelectedServerId((current) => (current === id ? null : current));
    // Клиенты удалённого сервера пропали и из подписок
    loadData();
  };

  const handleServerUpdated = (updated: Server) => {
    setServers((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
  };

  return (
    <Navbar
      servers={servers}
      bridges={bridges}
      subscribers={subscribers}
      user={user}
      readOnly={isGuest}
      navigation={navigation}
      live={live ? 'ws' : 'poll'}
      activeTab={activeTab}
      selectedServerId={selectedServerId}
      installedCatalogPlugins={installedCatalogPlugins}
      activePluginId={activePluginId}
      activePluginSection={activePluginSection}
      onSelectTab={(tab) => {
        if (tab === 'plugins') setCatalogFocusPluginId(null);
        setActiveTab(tab);
      }}
      onSelectServer={(id) => {
        if (id !== selectedServerId) setClients([]);
        setSelectedServerId(id);
      }}
      onSelectPlugin={(pluginId, section) => openPlugin(pluginId, section)}
      onOpenCommandPalette={() => setIsCommandPaletteOpen(true)}
      onAddServer={() => setIsAddServerOpen(true)}
      onAddSubscriber={() => {
        setEditingSubscriber(null);
        setIsAddSubscriberOpen(true);
      }}
      onOpenAccount={() => setIsAccountOpen(true)}
      onLogout={async () => {
        await api.logout();
        setUser(null);
      }}
    >
      {!offline && Object.keys(resourceErrors).length > 0 && (
        <div role="status" className="bg-warn-soft text-warn px-4 py-2 text-xs flex flex-wrap items-center gap-2">
          <span>Не удалось обновить {Object.keys(resourceErrors).map(key => ({
            servers: 'серверы', subscribers: 'подписки', bridges: 'мосты', settings: 'настройки',
            migration: 'перенос', panelIp: 'IP панели', plugins: 'плагины', clients: 'клиенты',
          } as Record<string, string>)[key]).join(', ')}. Данные могут быть устаревшими.</span>
          <button className="rounded-lg btn-press underline min-h-10" onClick={() => refresh()}>Обновить</button>
        </div>
      )}
      {offline && (
        <div role="status" className="bg-warn-soft border-b border-line text-warn text-xs">
          <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-2.5 flex flex-wrap items-center gap-2">
            <WifiOff className="w-4 h-4 flex-shrink-0" />
            <span>Нет связи с панелью: показаны последние полученные данные, панель переподключится сама.</span>
          </div>
        </div>
      )}

      {isGuest && (
        <div className="bg-info-soft border-b border-line text-info text-xs">
          <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-2.5 flex flex-wrap items-center gap-2">
            <Eye className="w-4 h-4 flex-shrink-0" />
            <span>Гостевой режим: панель открыта только для просмотра. Ссылки подписок, ключи и доступы к серверам скрыты.</span>
          </div>
        </div>
      )}

      {panelIpChange && (
        <div role="status" className="bg-warn-soft border-b border-line text-warn text-xs">
          <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-2.5 flex flex-wrap items-center gap-2">
            <AlertTriangle className="w-4 h-4 flex-shrink-0" />
            <span>
              IP панели изменился: <span className="font-mono">{panelIpChange.known}</span> → <span className="font-mono">{panelIpChange.detected}</span>.
              Домен, мосты и резервный домен пока ведут на старый адрес.
            </span>
            <button onClick={() => setActiveTab('security')} className="underline hover:text-ink">
              Обновить адрес
            </button>
          </div>
        </div>
      )}

      {migrationState === 'exporting' && (
        <div className="bg-warn-soft border-b border-line text-warn text-xs">
          <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-2.5 flex flex-wrap items-center gap-2">
            <AlertTriangle className="w-4 h-4 flex-shrink-0" />
            <span>
              Идёт перенос панели на другой сервер: изменения сейчас не сохраняются, опрос нод приостановлен.
            </span>
            <button onClick={() => setActiveTab('security')} className="underline hover:text-ink">
              Завершить или отменить перенос
            </button>
          </div>
        </div>
      )}

      <main ref={mainRef} className="flex-1 max-w-[1440px] w-full mx-auto px-4 sm:px-6 pt-5 pb-[max(1.25rem,env(safe-area-inset-bottom))]">
        <React.Suspense fallback={<div className="flex items-center justify-center py-24 text-faint text-sm">Загрузка раздела...</div>}>
        <div className={activeTab === 'servers' && servers.length > 0 ? '' : 'max-w-7xl mx-auto space-y-8'}>
        {activeTab === 'docs' ? (
          <DocumentationView />
        ) : loading ? (
          <div className="flex items-center justify-center py-24 text-faint text-sm">
            Загрузка данных...
          </div>
        ) : activeTab === 'overview' || activeTab === 'services' ? (
          user.role === 'admin' && <OverviewView key={`${identity}:${activeTab}`} owner={identity!} servicesOnly={activeTab === 'services'}
            servers={servers} subscribers={subscribers} plugins={installedCatalogPlugins} />
        ) : activeTab === 'providers' ? (
          <ProvidersView />
        ) : activeTab === 'plugins' ? (
          <PluginsView
            key={catalogFocusPluginId ?? 'catalog'}
            readOnly={isGuest || isOperator}
            initialPluginId={catalogFocusPluginId}
            onOpenPlugin={(pluginId) => openPlugin(pluginId)}
            onChanged={() => loadData()}
          />
        ) : activeTab === 'plugin' ? (
          activePlugin ? (
            <PluginWorkspaceView
              key={activePlugin.id}
              plugin={activePlugin}
              activeSection={activePluginSection ?? defaultPluginSection(activePlugin, isGuest) ?? 'instances'}
              readOnly={isGuest}
              servers={servers}
              bridges={bridges}
              subscribers={subscribers}
              publicUrl={publicUrl}
              subscriptionBase={subscriptionBase}
              onSelectSection={(sec) => setActivePluginSection(sec)}
              onOpenCatalog={() => {
                setCatalogFocusPluginId(activePlugin.id);
                setActiveTab('plugins');
              }}
              onOpenServer={(id) => {
                if (id !== selectedServerId) setClients([]);
                setSelectedServerId(id);
                setActiveTab('servers');
              }}
              onInstallServer={(s) => setInstallModalServer(s)}
              onEditParams={(s) => setParamsModalServer(s)}
              onSubscriptionUrlChange={setSubscriptionUrl}
              onChanged={loadData}
              onAddSubscriber={() => {
                setEditingSubscriber(null);
                setIsAddSubscriberOpen(true);
              }}
              onEditSubscriber={(sub) => {
                setEditingSubscriber(sub);
                setIsAddSubscriberOpen(true);
              }}
              onShowSubscription={(sub) => setSubscriptionModalSubId(sub.id)}
              onSubscriberUpdated={(updated) => {
                setSubscribers((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
              }}
              onSubscriberDeleted={(id) => {
                setSubscribers((prev) => prev.filter((s) => s.id !== id));
              }}
            />
          ) : (
            <div className="bg-card border border-line rounded-2xl p-8 text-center space-y-3">
              <p className="text-sm text-muted">Плагин отключён или не установлен.</p>
              <button
                type="button"
                data-guest-ok
                onClick={() => {
                  setCatalogFocusPluginId(null);
                  setActiveTab('plugins');
                }}
                className="inline-flex items-center gap-1.5 bg-soft hover:bg-soft-2 border border-line text-ink text-xs font-medium px-3.5 py-2 rounded-lg transition"
              >
                Открыть каталог плагинов
              </button>
            </div>
          )
        ) : activeTab === 'operations' ? (
          isGuest || isOperator ? null : <OperationsView servers={servers} />
        ) : activeTab === 'events' ? (
          <EventsView />
        ) : activeTab === 'uptime' ? (
          <UptimeView servers={servers} readOnly={isGuest || isOperator} />
        ) : activeTab === 'security' ? (
          /* Security: HTTPS & Fail2ban Tab */
          <SecurityView
            owner={identity!}
            navigation={navigation}
            onNavigationChange={value => {
              setNavState({ owner: identity!, value });
              try { localStorage.setItem('dementia.navigation.' + identity, JSON.stringify(value)); }
              catch { toast('Настройки действуют до закрытия страницы', 'info'); }
            }}
            publicUrl={publicUrl}
            onSettingsSaved={(settings) => {
            setPublicUrl(settings.public_url || null);
            setSubscriptionUrl(settings.subscription_url || null);
          }}
            onMigrationChange={loadData}
          />
        ) : servers.length === 0 ? (
          /* Empty Servers Screen */
          <div className="max-w-2xl mx-auto text-center py-16 px-6 bg-card border border-line rounded-2xl shadow-pop space-y-6">
            <div className="w-16 h-16 rounded-2xl bg-brand mx-auto flex items-center justify-center shadow-pop">
              <ShieldCheck className="w-9 h-9 text-on-accent stroke-[2.5]" />
            </div>

            <div className="space-y-2">
              <h2 className="text-2xl font-bold text-ink tracking-tight">
                Добро пожаловать в Dementia Panel
              </h2>
              <p className="text-sm text-muted max-w-lg mx-auto">
                Добавляйте удаленные серверы по SSH, и панель автоматически развернет изолированный Docker-контейнер с AmneziaWG или VLESS Reality и сгенерирует подписки для клиентов.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-left pt-2">
              <div className="p-4 bg-paper border border-line rounded-2xl">
                <Terminal className="w-5 h-5 text-ok mb-2" />
                <h4 className="text-xs font-semibold text-ink">Agentless по SSH</h4>
                <p className="text-xs text-muted mt-1">Никаких сторонних демонов на сервере — только чистый Docker.</p>
              </div>

              <div className="p-4 bg-paper border border-line rounded-2xl">
                <Sparkles className="w-5 h-5 text-info mb-2" />
                <h4 className="text-xs font-semibold text-ink">Параметры протокола</h4>
                <p className="text-xs text-muted mt-1">Автоматическая генерация параметров AmneziaWG или Reality для каждой ноды.</p>
              </div>

              <div className="p-4 bg-paper border border-line rounded-2xl">
                <Zap className="w-5 h-5 text-warn mb-2" />
                <h4 className="text-xs font-semibold text-ink">Подписки Incy и mihomo</h4>
                <p className="text-xs text-muted mt-1">Автообновление списка серверов без ручной настройки.</p>
              </div>
            </div>

            <div className="pt-4">
              {!isOperator && (
              <button
                onClick={() => setIsAddServerOpen(true)}
                className="inline-flex items-center gap-2 bg-brand text-on-accent font-bold text-sm px-6 py-3 rounded-2xl transition border border-line btn-press"
              >
                <Plus className="w-4 h-4" />
                <span>Добавить первый сервер</span>
              </button>
              )}
            </div>
          </div>
        ) : (
          /* Карта сети с инспектором (или список) */
          <ServersView
            key={identity}
            owner={identity!}
            readOnly={isGuest}
            operator={isOperator}
            installedPlugins={installedPlugins}
            catalogPlugins={installedCatalogPlugins}
            servers={servers}
            bridges={bridges}
            subscribers={subscribers}
            clients={clients}
            selectedServerId={selectedServerId}
            onSelectServer={(id) => {
              if (id !== selectedServerId) setClients([]);
              setSelectedServerId(id);
            }}
            onInstallServer={(s) => setInstallModalServer(s)}
            onEditParams={(s) => setParamsModalServer(s)}
            onServerDeleted={handleServerDeleted}
            onEditServer={(s) => setEditingServer(s)}
            onServerChanged={loadData}
            onAddClient={() => setIsAddClientOpen(true)}
            onShowQr={handleShowQr}
            onClientUpdated={handleClientUpdated}
            onClientDeleted={handleClientDeleted}
            onOpenBridges={() => {
              if (installedPlugins.includes('amneziawg')) {
                openPlugin('amneziawg', 'bridges');
              } else {
                setCatalogFocusPluginId('amneziawg');
                setActiveTab('plugins');
              }
            }}
          />
        )}
        </div>
        </React.Suspense>
      </main>

      {isCommandPaletteOpen && (
        <CommandPalette
          operator={user.role === 'operator'}
          servers={servers}
          installedCatalogPlugins={installedCatalogPlugins}
          readOnly={isGuest}
          onClose={() => setIsCommandPaletteOpen(false)}
          onSelectServer={(id) => {
            if (id !== selectedServerId) setClients([]);
            setSelectedServerId(id);
            setActiveTab('servers');
          }}
          onSelectTab={(tab) => {
            if (tab === 'plugins') setCatalogFocusPluginId(null);
            setActiveTab(tab);
          }}
          onSelectPlugin={(pluginId) => openPlugin(pluginId)}
        />
      )}

      {/* Modals */}
      <AddServerModal
        isOpen={isAddServerOpen || !!editingServer}
        editingServer={editingServer}
        onClose={() => {
          setIsAddServerOpen(false);
          setEditingServer(null);
        }}
        onServerAdded={handleServerAdded}
        onServerUpdated={handleServerUpdated}
      />

      <InstallLogsModal
        isOpen={!!installModalServer}
        server={installModalServer}
        onClose={() => setInstallModalServer(null)}
        onFinished={loadData}
      />

      {paramsModalServer?.protocol === 'vless' ? (
        <VlessParamsModal
          key={paramsModalServer.id}
          server={paramsModalServer}
          onClose={() => setParamsModalServer(null)}
          onUpdated={handleServerUpdated}
        />
      ) : (
        <AwgParamsModal
          isOpen={!!paramsModalServer}
          server={paramsModalServer}
          onClose={() => setParamsModalServer(null)}
          onUpdated={handleServerUpdated}
        />
      )}

      <AddClientModal
        isOpen={isAddClientOpen}
        serverId={selectedServerId}
        serverName={selectedServer?.name || ''}
        protocol={selectedServer?.protocol}
        onClose={() => setIsAddClientOpen(false)}
        onClientAdded={handleClientAdded}
      />

      <AddSubscriberModal
        isOpen={isAddSubscriberOpen}
        servers={servers}
        editingSubscriber={editingSubscriber}
        onClose={() => setIsAddSubscriberOpen(false)}
        onSaved={() => loadData()}
      />

      <SubscriptionModal
        isOpen={!!subscriptionModalSub}
        subscriber={subscriptionModalSub}
        publicUrl={subscriptionBase}
        onClose={() => setSubscriptionModalSubId(null)}
        onTokenReset={(updated) => {
          setSubscribers((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
        }}
      />

      <AccountModal
        isOpen={isAccountOpen}
        user={user}
        onClose={() => setIsAccountOpen(false)}
        onUsernameChanged={(updated) => setUser(updated)}
      />

      <QrCodeModal
        isOpen={!!qrModalClientId}
        clientId={qrModalClientId}
        qrData={qrData}
        onClose={() => {
          setQrModalClientId(null);
          setQrData(null);
        }}
      />
    </Navbar>
  );
};

export default App;
