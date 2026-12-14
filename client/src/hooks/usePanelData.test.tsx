import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { usePanelData } from './usePanelData';
import { api } from '../api';
import type { AdminUser, Server } from '../types';

vi.mock('../api', () => {
  const serverFixture = { id: 1, name: 'frankfurt' };
  return ({
  api: {
    getServers: vi.fn().mockResolvedValue([serverFixture]),
    getSubscribers: vi.fn().mockResolvedValue([{ id: 1, name: 'alice' }]),
    getBridges: vi.fn().mockResolvedValue([{ id: 1 }]),
    getSettings: vi.fn().mockResolvedValue({ public_url: 'https://panel.example.com', subscription_url: null }),
    getMigrationStatus: vi.fn().mockResolvedValue({ state: 'idle' }),
    getPanelIp: vi.fn().mockResolvedValue({ changed: false }),
    getPlugins: vi.fn().mockResolvedValue({ installed_ids: ['privatebin'], catalog: [{ id: 'privatebin' }] }),
    getClients: vi.fn().mockResolvedValue([]),
  },
  });
});

vi.mock('../live', () => ({
  useLiveUpdates: vi.fn().mockReturnValue('poll'),
}));

const admin: AdminUser = { id: 1, username: 'admin', role: 'admin' } as AdminUser;
const otherAdmin: AdminUser = { id: 2, username: 'admin2', role: 'admin' } as AdminUser;

describe('usePanelData: очистка данных прежней сессии', () => {
  it('загружает данные авторизованного пользователя', async () => {
    const { result } = renderHook(() => usePanelData({ user: admin, isGuest: false }));
    await waitFor(() => expect(result.current.servers.length).toBe(1));
    expect(result.current.subscribers.length).toBe(1);
    expect(result.current.installedPlugins).toContain('privatebin');
    expect(result.current.publicUrl).toBe('https://panel.example.com');
  });

  it('использует начально выбранную ноду из deep link и загружает её клиентов', async () => {
    vi.mocked(api.getClients).mockClear();
    const { result } = renderHook(() => usePanelData({ user: admin, isGuest: false, initialSelectedServerId: 1 }));

    await waitFor(() => expect(result.current.selectedServerId).toBe(1));
    expect(api.getClients).toHaveBeenCalledWith(1);
  });

  it('не стирает ноду из deep link при первом разрешении сессии null → пользователь', async () => {
    const { result, rerender } = renderHook(({ user }) => usePanelData({ user, isGuest: false, initialSelectedServerId: 1 }), {
      initialProps: { user: null as AdminUser | null },
    });

    rerender({ user: admin });

    await waitFor(() => expect(result.current.servers.length).toBe(1));
    expect(result.current.selectedServerId).toBe(1);
    expect(api.getClients).toHaveBeenCalledWith(1);
  });

  it('при выходе (user=null) все авторизованные данные стираются', async () => {
    const { result, rerender } = renderHook(({ user }) => usePanelData({ user, isGuest: false }), {
      initialProps: { user: admin as AdminUser | null },
    });
    await waitFor(() => expect(result.current.servers.length).toBe(1));
    expect(result.current.publicUrl).not.toBeNull();

    rerender({ user: null });
    await waitFor(() => expect(result.current.servers.length).toBe(0));
    expect(result.current.subscribers.length).toBe(0);
    expect(result.current.bridges.length).toBe(0);
    expect(result.current.installedPlugins.length).toBe(0);
    expect(result.current.catalogPlugins.length).toBe(0);
    expect(result.current.selectedServerId).toBeNull();
    expect(result.current.publicUrl).toBeNull();
  });

  it('отбрасывает поздний ответ прежней сессии после выхода', async () => {
    const staleServers = [{ id: 1, name: 'frankfurt' } as Server];
    let resolveServers!: (servers: Server[]) => void;
    vi.mocked(api.getServers).mockImplementationOnce(
      () => new Promise<Server[]>((resolve) => { resolveServers = resolve; })
    );
    const { result, rerender } = renderHook(({ user }) => usePanelData({ user, isGuest: false }), {
      initialProps: { user: admin as AdminUser | null },
    });
    await waitFor(() => expect(api.getServers).toHaveBeenCalledTimes(1));

    rerender({ user: null });
    await act(async () => {
      resolveServers(staleServers);
    });

    expect(result.current.servers).toEqual([]);
    expect(result.current.subscribers).toEqual([]);
  });

  it('при смене пользователя (другой id) данные прежней сессии не показываются', async () => {
    const { result, rerender } = renderHook(({ user }) => usePanelData({ user, isGuest: false }), {
      initialProps: { user: admin as AdminUser | null },
    });
    await waitFor(() => expect(result.current.servers.length).toBe(1));

    rerender({ user: otherAdmin });
    // Сразу после смены пользователя прежние данные уже стёрты — до ответа новых запросов
    expect(result.current.servers.length).toBe(0);
    expect(result.current.subscribers.length).toBe(0);
    expect(result.current.publicUrl).toBeNull();
    // Затем данные нового пользователя загружаются заново
    await waitFor(() => expect(result.current.servers.length).toBe(1));
  });

  it('повторный вход после выхода тоже считается сменой сессии и стирает прежние данные', async () => {
    const { result, rerender } = renderHook(({ user }) => usePanelData({ user, isGuest: false }), {
      initialProps: { user: admin as AdminUser | null },
    });
    await waitFor(() => expect(result.current.servers.length).toBe(1));

    rerender({ user: null });
    await waitFor(() => expect(result.current.servers.length).toBe(0));
    rerender({ user: otherAdmin });

    expect(result.current.servers.length).toBe(0);
    expect(result.current.subscribers.length).toBe(0);
    expect(result.current.publicUrl).toBeNull();
    await waitFor(() => expect(result.current.servers.length).toBe(1));
  });
});

it('при частичной ошибке сохраняет успешные ответы и снимает предупреждение после восстановления', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    vi.mocked(api.getSubscribers).mockRejectedValueOnce(new Error('Нет подписок'));
    const { result } = renderHook(() => usePanelData({ user: admin, isGuest: false }));
    await waitFor(() => expect(result.current.resourceErrors.subscribers).toBe('Нет подписок'));
    expect(result.current.offline).toBe(false);
    expect(result.current.servers.length).toBe(1);
    await act(async () => { await result.current.loadData(); });
    expect(result.current.resourceErrors.subscribers).toBeUndefined();
  } finally {
    log.mockRestore();
  }
});
