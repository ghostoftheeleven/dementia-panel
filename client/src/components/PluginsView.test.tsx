import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { FeedbackProvider } from './ui/Feedback';
import { PluginsView } from './PluginsView';
import { api } from '../api';

vi.mock('../api', () => ({
  api: {
    getPlugins: vi.fn(),
    installPlugin: vi.fn(),
    uninstallPlugin: vi.fn(),
    addPluginRepo: vi.fn(),
    syncPluginRepo: vi.fn(),
    deletePluginRepo: vi.fn(),
  },
}));

const sampleOverview = {
  installed_ids: [],
  repos: [
    {
      id: 'official',
      name: 'Официальный каталог Dementia',
      url: null,
      description: 'Базовые официальные плагины',
      builtin: true,
      plugin_count: 2,
      last_synced_at: null,
      last_error: null,
    },
  ],
  catalog: [
    {
      id: 'amneziawg',
      name: 'AmneziaWG',
      short_description: 'VPN-ноды AmneziaWG 3.x и подписки',
      description: 'Полное описание AmneziaWG',
      author: 'Dementia Team',
      category: 'vpn' as const,
      version: '1.0.0',
      kind: 'builtin' as const,
      changelog: [{ version: '1.0.0', date: '2026-12-01', changes: ['Первый релиз плагина'] }],
      repo_id: 'official',
      repo_name: 'Официальный каталог Dementia',
      repo_builtin: true,
      installed: false,
      enabled: false,
      installed_version: null,
      update_available: false,
    },
  ],
};

describe('PluginsView', () => {
  beforeEach(() => {
    vi.mocked(api.getPlugins).mockResolvedValue(sampleOverview);
    vi.mocked(api.installPlugin).mockResolvedValue({ ...sampleOverview.catalog[0], installed: true, enabled: true, installed_version: '1.0.0' });
    vi.mocked(api.addPluginRepo).mockResolvedValue({
      id: 'repo-1',
      name: 'Community',
      url: 'https://example.com/catalog.json',
      description: 'Сторонние плагины',
      builtin: false,
      plugin_count: 3,
      last_synced_at: '2026-12-01T00:00:00Z',
      last_error: null,
    });
  });

  it('открывает страничку плагина с историей версий и устанавливает его', async () => {
    const onChanged = vi.fn();
    render(
      <FeedbackProvider>
        <PluginsView onChanged={onChanged} />
      </FeedbackProvider>,
    );

    fireEvent.click(await screen.findByText('AmneziaWG'));
    expect(screen.getByText('Полное описание AmneziaWG')).toBeInTheDocument();
    expect(screen.getByText('Первый релиз плагина')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Установить' }));
    await waitFor(() => expect(api.installPlugin).toHaveBeenCalledWith('amneziawg'));
    expect(onChanged).toHaveBeenCalled();
  });

  it('позволяет добавить сторонний репозиторий плагинов', async () => {
    render(
      <FeedbackProvider>
        <PluginsView />
      </FeedbackProvider>,
    );

    fireEvent.click(await screen.findByRole('tab', { name: /Репозитории/ }));
    fireEvent.change(screen.getByPlaceholderText(/catalog\.json/), {
      target: { value: 'https://example.com/catalog.json' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Добавить' }));
    await waitFor(() => expect(api.addPluginRepo).toHaveBeenCalledWith('https://example.com/catalog.json'));
  });
});
