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

vi.mock('./live', () => ({ useLiveUpdates: vi.fn().mockReturnValue(false) }));

vi.mock('./components/Navbar', () => ({
  Navbar: ({ children, activeTab, selectedServerId, activePluginId, activePluginSection, onLogout, onSelectPlugin }: any) => {
    const route = activeTab === 'plugin'
      ? `#/plugins/${activePluginId ?? ''}${activePluginSection ? `/${activePluginSection}` : ''}`
      : activeTab === 'servers' && selectedServerId
        ? `#/servers/${selectedServerId}`
        : `#/${activeTab}`;
    return (
      <div>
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
vi.mock('./components/ServersView', () => ({ ServersView: () => <div>servers-view</div> }));
vi.mock('./components/SecurityView', () => ({ SecurityView: () => <div>security-view</div> }));
vi.mock('./components/ProvidersView', () => ({ ProvidersView: () => <div /> }));
vi.mock('./components/UptimeView', () => ({ UptimeView: () => <div /> }));
vi.mock('./components/EventsView', () => ({ EventsView: () => <div /> }));
vi.mock('./components/PluginsView', () => ({ PluginsView: () => <div /> }));
vi.mock('./components/PluginWorkspaceView', () => ({ PluginWorkspaceView: () => <div>plugin-view</div> }));
vi.mock('./components/DocumentationView', () => ({ DocumentationView: () => <div /> }));
vi.mock('./components/AddServerModal', () => ({ AddServerModal: () => null }));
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
      expect(screen.getByTestId('navbar-route')).toHaveTextContent('#/servers');
      expect(window.location.hash).toBe('#/servers');
    });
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
