// @vitest-environment-options {"url":"https://panel.example/"}
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FeedbackProvider } from './components/ui/Feedback';
import { App } from './App';
import type { AdminUser } from './types';

const api = vi.hoisted(() => ({
  me: vi.fn(),
  logout: vi.fn(),
  getServers: vi.fn(),
  getSubscribers: vi.fn(),
  getBridges: vi.fn(),
  getSettings: vi.fn(),
  getMigrationStatus: vi.fn(),
  getPanelIp: vi.fn(),
  getPlugins: vi.fn(),
  getClients: vi.fn(),
}));

vi.mock('./api', () => ({
  api,
  getToken: vi.fn(() => null),
  setToken: vi.fn(),
  clearToken: vi.fn(),
}));

vi.mock('./api/hosts', () => ({ hostsApi: { list: vi.fn().mockResolvedValue([]) } }));
vi.mock('./live', () => ({ useLiveUpdates: vi.fn().mockReturnValue(false) }));

vi.mock('./components/Navbar', () => ({
  Navbar: ({ children, activeTab, selectedServerId, activePluginId, activePluginSection, onLogout, onSelectPlugin, onAddServer }: any) => {
    const route = activeTab === 'plugin'
      ? `#/plugins/${activePluginId ?? ''}${activePluginSection ? `/${activePluginSection}` : ''}`
      : activeTab === 'servers' && selectedServerId
        ? `#/servers/${selectedServerId}`
        : `#/${activeTab}`;
    return (
      <div>
        <button onClick={onAddServer}>Добавить сервер</button>
        <output data-testid="navbar-route">{route}</output>
        <button type="button" onClick={() => onSelectPlugin('sirena', 'incidents')}>open-plugin</button>
        <button type="button" onClick={() => void onLogout()}>logout-test</button>
        {children}
      </div>
    );
  },
}));

vi.mock('./components/LoginView', () => ({
  LoginView: ({ onLoginSuccess }: any) => (
    <button type="button" onClick={() => onLoginSuccess({ id: 2, username: 'second', role: 'admin' })}>login-test</button>
  ),
}));
vi.mock('./components/ServersView', () => ({ ServersView: ({ servers, inventoryEnabled, onAddServer }: React.ComponentProps<typeof import('./components/ServersView').ServersView>) =>
  inventoryEnabled && !servers.length ? <button onClick={onAddServer}>Добавить первый сервер</button> : <div>servers-view</div> }));
vi.mock('./components/SecurityView', () => ({ SecurityView: () => <div>security-view</div> }));
vi.mock('./components/ProvidersView', () => ({ ProvidersView: () => <div /> }));
vi.mock('./components/UptimeView', () => ({ UptimeView: ({ readOnly }: any) => <div data-testid="uptime-view" data-readonly={String(readOnly)} /> }));
vi.mock('./components/EventsView', () => ({ EventsView: () => <div /> }));
vi.mock('./components/PluginsView', () => ({ PluginsView: () => <div /> }));
vi.mock('./components/PluginWorkspaceView', () => ({ PluginWorkspaceView: () => <div>plugin-view</div> }));
vi.mock('./components/DocumentationView', () => ({ DocumentationView: () => <div /> }));

vi.mock('./components/InstallLogsModal', () => ({ InstallLogsModal: () => null }));
vi.mock('./components/AwgParamsModal', () => ({ AwgParamsModal: () => null }));
vi.mock('./components/VlessParamsModal', () => ({ VlessParamsModal: () => null }));
vi.mock('./components/AddClientModal', () => ({ AddClientModal: () => null }));
vi.mock('./components/AddSubscriberModal', () => ({ AddSubscriberModal: () => null }));
vi.mock('./components/SubscriptionModal', () => ({ SubscriptionModal: () => null }));
vi.mock('./components/AccountModal', () => ({ AccountModal: () => null }));
vi.mock('./components/QrCodeModal', () => ({ QrCodeModal: () => null }));

const admin: AdminUser = { id: 1, username: 'admin', role: 'admin' };
const guest: AdminUser = { id: 3, username: 'guest', role: 'guest' };
const operator: AdminUser = { id: 0, username: 'operator', role: 'operator' };

function renderApp() {
  return render(
    <FeedbackProvider>
      <App />
    </FeedbackProvider>
  );
}

beforeEach(() => {
  window.history.replaceState(null, '', '/');
  vi.clearAllMocks();
  api.me.mockResolvedValue({ user: admin });
  api.logout.mockResolvedValue(undefined);
  api.getServers.mockResolvedValue([{ id: 1, name: 'frankfurt' }]);
  api.getSubscribers.mockResolvedValue([]);
  api.getBridges.mockResolvedValue([]);
  api.getSettings.mockResolvedValue({ public_url: null, subscription_url: null });
  api.getMigrationStatus.mockResolvedValue({ state: 'idle' });
  api.getPanelIp.mockResolvedValue({ changed: false });
  api.getPlugins.mockResolvedValue({
    installed_ids: ['sirena'],
    catalog: [{ id: 'sirena', name: 'Sirena', menu: [{ id: 'incidents', label: 'Инциденты', guestAllowed: true }] }],
  });
  api.getClients.mockResolvedValue([]);
});

describe('App: deep link при первой проверке сессии', () => {
  it('предлагает подключить первый сервер без установки VPN и подписок', async () => {
    window.history.replaceState(null, '', '/#/servers');
    api.getServers.mockResolvedValue([]);
    api.getPlugins.mockResolvedValue({ installed_ids: [], catalog: [] });
    renderApp();
    expect(await screen.findByText('Добавить первый сервер')).toBeVisible();
    expect(screen.queryByText('Подключить агента')).toBeNull();
    expect(screen.queryByText(/AmneziaWG|VLESS|подписки/i)).toBeNull();
    for (const label of ['Добавить первый сервер', 'Добавить сервер']) {
      fireEvent.click(screen.getByText(label));
      expect(screen.getByLabelText('Операционная система')).toHaveValue('linux');
      expect(screen.getByRole('button', { name: 'Получить скрипт установки' })).toBeVisible();
      expect(screen.queryByLabelText('Пароль SSH')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Закрыть' }));
    }
    fireEvent.click(screen.getByText('Добавить сервер'));
    fireEvent.click(screen.getByText('Подключить по SSH'));
    expect(screen.getByLabelText('Пароль SSH')).toBeVisible();
  });

  it('сохраняет deep link плагина после начального ответа /auth/me', async () => {
    window.history.replaceState(null, '', '/#/plugins/sirena/incidents');
    renderApp();

    await waitFor(() => {
      expect(screen.getByTestId('navbar-route')).toHaveTextContent('#/plugins/sirena/incidents');
      expect(window.location.hash).toBe('#/plugins/sirena/incidents');
    });
  });

  it('сохраняет выбранную ноду из deep link после начального ответа /auth/me', async () => {
    window.history.replaceState(null, '', '/#/servers/1');
    renderApp();

    await waitFor(() => {
      expect(screen.getByTestId('navbar-route')).toHaveTextContent('#/servers/1');
      expect(window.location.hash).toBe('#/servers/1');
      expect(api.getClients).toHaveBeenCalledWith(1);
    });
  });

  it('гостевой deep link в закрытый раздел по-прежнему заменяется серверами', async () => {
    window.history.replaceState(null, '', '/#/security');
    api.me.mockResolvedValue({ user: guest });
    renderApp();

    await waitFor(() => {
      expect(screen.queryByText('Подключить по SSH')).toBeNull();
      expect(screen.getByTestId('navbar-route')).toHaveTextContent('#/servers');
      expect(window.location.hash).toBe('#/servers');
    });
  });


  it('гостевой deep link в мониторинг закрыт, потому что сервер не отдаёт /api/uptime гостю', async () => {
    window.history.replaceState(null, '', '/#/uptime');
    api.me.mockResolvedValue({ user: guest });
    renderApp();

    await waitFor(() => {
      expect(screen.getByTestId('navbar-route')).toHaveTextContent('#/servers');
      expect(window.location.hash).toBe('#/servers');
    });
  });

  it.each(['security', 'providers', 'operations'])('операторский deep link в /%s заменяется серверами', async (tab) => {
    window.history.replaceState(null, '', `/#/${tab}`);
    api.me.mockResolvedValue({ user: operator });
    renderApp();

    await waitFor(() => {
      expect(screen.getByTestId('navbar-route')).toHaveTextContent('#/servers');
      expect(window.location.hash).toBe('#/servers');
    });
  });

  it('гостю недоступна рабочая область без разрешённых разделов', async () => {
    api.me.mockResolvedValue({ user: guest });
    api.getPlugins.mockResolvedValue({ installed_ids: ['sirena'], catalog: [
      { id: 'sirena', kind: 'runtime', name: 'Сирена', menu: [{ id: 'incidents', label: 'Инциденты', guestAllowed: false }] },
    ] });
    window.history.replaceState(null, '', '/#/plugins/sirena/incidents');
    renderApp();
    await waitFor(() => expect(window.location.hash).toBe('#/servers'));
    expect(screen.queryByText('plugin-view')).toBeNull();
  });

  it('операторский deep link в чужой плагин заменяется серверами, а Сирена остаётся доступной', async () => {
    api.me.mockResolvedValue({ user: operator });
    window.history.replaceState(null, '', '/#/plugins/amneziawg/subscribers');
    const { unmount } = renderApp();
    await waitFor(() => expect(screen.getByTestId('navbar-route')).toHaveTextContent('#/servers'));
    unmount();

    window.history.replaceState(null, '', '/#/plugins/sirena/incidents');
    renderApp();
    await waitFor(() => expect(screen.getByTestId('navbar-route')).toHaveTextContent('#/plugins/sirena/incidents'));
  });

  it('оператор видит мониторинг в режиме только чтения', async () => {
    window.history.replaceState(null, '', '/#/uptime');
    api.me.mockResolvedValue({ user: operator });
    renderApp();

    const view = await screen.findByTestId('uptime-view');
    expect(view).toHaveAttribute('data-readonly', 'true');
    expect(screen.getByTestId('navbar-route')).toHaveTextContent('#/uptime');
  });

  it('выход и вход другого пользователя по-прежнему сбрасывают маршрут прежней сессии', async () => {
    renderApp();
    fireEvent.click(await screen.findByRole('button', { name: 'open-plugin' }));
    await waitFor(() => expect(screen.getByTestId('navbar-route')).toHaveTextContent('#/plugins/sirena/incidents'));

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'logout-test' }));
    });
    fireEvent.click(await screen.findByRole('button', { name: 'login-test' }));

    await waitFor(() => expect(screen.getByTestId('navbar-route')).toHaveTextContent('#/servers'));
    expect(window.location.hash).toBe('#/servers');
  });
});

it('применяет персональную стартовую страницу только при входе без адреса раздела', async () => {
  const key = 'dementia.navigation.1:admin';
  localStorage.setItem(key, JSON.stringify({ start: 'security' }));
  try {
    renderApp();
    await waitFor(() => expect(window.location.hash).toBe('#/security'));
    expect(screen.getByTestId('navbar-route')).toHaveTextContent('#/security');
  } finally { localStorage.removeItem(key); }
});
