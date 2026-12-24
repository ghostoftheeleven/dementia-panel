import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { FeedbackProvider } from './ui/Feedback';
import { PluginsView } from './PluginsView';
import { api } from '../api';
import type { CatalogPluginItem } from '../types';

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

const sdk5Plugin: CatalogPluginItem = {
  ...sampleOverview.catalog[0],
  id: 'sirena',
  name: 'Сирена',
  short_description: 'Мини-SIEM для нод',
  description: 'Корреляция событий безопасности на нодах',
  version: '1.3.0',
  kind: 'runtime' as const,
  sdk_version: 5,
  permissions: ['db', 'ssh', 'telegram', 'settings', 'scheduler', 'lifecycle'],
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

  it('показывает разрешения SDK v6 в доступной кнопке карточки', async () => {
    vi.mocked(api.getPlugins).mockResolvedValue({ ...sampleOverview, catalog: [{
      ...sdk5Plugin, sdk_version: 6,
      permissions: ['storage:read', 'storage:write', 'tasks:register', 'health:register', 'services:register'],
    }] });
    render(<FeedbackProvider><PluginsView /></FeedbackProvider>);
    const card = await screen.findByRole('button', { name: /Сирена/ });
    expect(card).toHaveTextContent('Чтение хранилища плагина');
    expect(card).toHaveTextContent('Регистрация проверок состояния');
    expect(card).not.toHaveTextContent(/:register|storage:/);
  });

  it('открывает рабочую область установленного плагина прямо из раздела плагинов', async () => {
    const open = vi.fn();
    render(<FeedbackProvider><PluginsView onOpenPlugin={open} workspaces={[{ ...sdk5Plugin, installed: true }]} /></FeedbackProvider>);
    const list = await screen.findByLabelText('Установленные плагины');
    expect(within(list).getByText(sdk5Plugin.short_description)).toBeVisible();
    fireEvent.click(within(list).getByRole('button', { name: 'Сирена' }));
    expect(open).toHaveBeenCalledWith('sirena');
    expect(within(list).queryByText('AmneziaWG')).toBeNull();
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

  it('последовательно обновляет все плагины, показывает прогресс и продолжает после ошибки', async () => {
    const first = {
      ...sampleOverview.catalog[0],
      id: 'first-plugin',
      name: 'First Plugin',
      version: '1.1.0',
      installed: true,
      enabled: true,
      installed_version: '1.0.0',
      update_available: true,
    };
    const second = {
      ...first,
      id: 'second-plugin',
      name: 'Second Plugin',
    };
    vi.mocked(api.getPlugins).mockResolvedValue({
      ...sampleOverview,
      installed_ids: ['first-plugin', 'second-plugin'],
      catalog: [first, second],
    });

    let finishFirst!: (value: typeof first) => void;
    let failSecond!: (error: Error) => void;
    const firstUpdate = new Promise<typeof first>((resolve) => { finishFirst = resolve; });
    const secondUpdate = new Promise<typeof second>((_resolve, reject) => { failSecond = reject; });
    vi.mocked(api.installPlugin).mockClear().mockImplementation((id) =>
      id === 'first-plugin' ? firstUpdate : secondUpdate,
    );

    render(
      <FeedbackProvider>
        <PluginsView />
      </FeedbackProvider>,
    );

    const updateAll = await screen.findByRole('button', { name: 'Обновить все (2)' });
    fireEvent.click(updateAll);

    await waitFor(() => expect(api.installPlugin).toHaveBeenCalledWith('first-plugin'));
    expect(api.installPlugin).not.toHaveBeenCalledWith('second-plugin');
    expect(screen.getByRole('button', { name: /Обновление 0\/2/ })).toBeDisabled();

    finishFirst(first);
    await waitFor(() => expect(api.installPlugin).toHaveBeenCalledWith('second-plugin'));
    expect(screen.getByRole('button', { name: /Обновление 1\/2/ })).toBeDisabled();

    failSecond(new Error('registry unavailable'));
    expect(await screen.findByText('Обновлено: 1, не удалось: 1')).toBeInTheDocument();
    expect(vi.mocked(api.installPlugin).mock.calls.map(([id]) => id)).toEqual(['first-plugin', 'second-plugin']);
  });

  it('показывает SDK v5 и русские разрешения в каталоге и на странице плагина', async () => {
    vi.mocked(api.getPlugins).mockResolvedValue({
      ...sampleOverview,
      catalog: [sdk5Plugin],
    });
    render(
      <FeedbackProvider>
        <PluginsView />
      </FeedbackProvider>,
    );

    expect(await screen.findByText('База данных панели')).toBeInTheDocument();
    expect(screen.getByText('SSH-доступ к нодам')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Сирена'));
    expect(screen.getAllByText('SDK v5').length).toBeGreaterThan(0);
    expect(screen.getByText('Разрешения Plugin SDK v5')).toBeInTheDocument();
    for (const label of ['База данных панели', 'SSH-доступ к нодам', 'Уведомления в Telegram', 'Фоновые задачи']) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }
  });

  it('требует явного просмотра разрешений перед установкой SDK v5 и отменяет установку', async () => {
    vi.mocked(api.getPlugins).mockResolvedValue({
      ...sampleOverview,
      catalog: [sdk5Plugin],
    });
    vi.mocked(api.installPlugin).mockClear();
    render(
      <FeedbackProvider>
        <PluginsView />
      </FeedbackProvider>,
    );

    fireEvent.click(await screen.findByText('Сирена'));
    fireEvent.click(screen.getByRole('button', { name: 'Установить' }));
    const dialog = await screen.findByRole('dialog', { name: 'Разрешения плагина «Сирена»' });
    expect(dialog).toHaveTextContent('База данных панели');
    expect(dialog).toHaveTextContent('SSH-доступ к нодам');
    expect(dialog).toHaveTextContent('выполняется в процессе панели');
    expect(api.installPlugin).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Отмена' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.installPlugin).not.toHaveBeenCalled();
  });

  it('после подтверждения разрешений устанавливает SDK v5 плагин', async () => {
    vi.mocked(api.getPlugins).mockResolvedValue({
      ...sampleOverview,
      catalog: [sdk5Plugin],
    });
    vi.mocked(api.installPlugin).mockClear().mockResolvedValue({
      ...sdk5Plugin,
      permissions: sdk5Plugin.permissions,
      installed: true,
      enabled: true,
      installed_version: sdk5Plugin.version,
    });
    render(
      <FeedbackProvider>
        <PluginsView />
      </FeedbackProvider>,
    );

    fireEvent.click(await screen.findByText('Сирена'));
    fireEvent.click(screen.getByRole('button', { name: 'Установить' }));
    const dialog = await screen.findByRole('dialog', { name: 'Разрешения плагина «Сирена»' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Установить' }));
    await waitFor(() => expect(api.installPlugin).toHaveBeenCalledWith('sirena'));
  });

  it('требует повторного просмотра разрешений перед обновлением SDK v5 плагина', async () => {
    const installedSdk5 = {
      ...sdk5Plugin,
      installed: true,
      enabled: true,
      installed_version: '1.2.0',
      update_available: true,
    };
    vi.mocked(api.getPlugins).mockResolvedValue({
      ...sampleOverview,
      installed_ids: ['sirena'],
      catalog: [installedSdk5],
    });
    vi.mocked(api.installPlugin).mockClear().mockResolvedValue({
      ...installedSdk5,
      installed_version: sdk5Plugin.version,
      update_available: false,
    });
    render(
      <FeedbackProvider>
        <PluginsView />
      </FeedbackProvider>,
    );

    fireEvent.click(await screen.findByText('Сирена'));
    fireEvent.click(screen.getByRole('button', { name: 'Обновить до v1.3.0' }));
    const dialog = await screen.findByRole('dialog', { name: 'Разрешения плагина «Сирена»' });
    expect(dialog).toHaveTextContent('Перед обновлением проверьте возможности');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Обновить' }));
    await waitFor(() => expect(api.installPlugin).toHaveBeenCalledWith('sirena'));
  });

  it('показывает diff новых и снятых разрешений при обновлении SDK v5 плагина', async () => {
    const installedSdk5 = {
      ...sdk5Plugin,
      installed: true,
      enabled: true,
      installed_version: '1.3.0',
      version: '1.4.0',
      installed_sdk_version: 5,
      installed_permissions: ['db', 'ssh', 'settings'] as const,
      permissions: ['db', 'ssh', 'telegram'] as const,
      update_available: true,
    };
    vi.mocked(api.getPlugins).mockResolvedValue({
      ...sampleOverview,
      installed_ids: ['sirena'],
      catalog: [installedSdk5 as unknown as CatalogPluginItem],
    });
    vi.mocked(api.installPlugin).mockClear().mockResolvedValue({
      ...(installedSdk5 as unknown as CatalogPluginItem),
      installed_version: '1.4.0',
      update_available: false,
    });
    render(
      <FeedbackProvider>
        <PluginsView />
      </FeedbackProvider>,
    );

    fireEvent.click(await screen.findByText('Сирена'));
    fireEvent.click(screen.getByRole('button', { name: 'Обновить до v1.4.0' }));
    const dialog = await screen.findByRole('dialog', { name: 'Разрешения плагина «Сирена»' });
    expect(dialog).toHaveTextContent('Новые разрешения:');
    expect(dialog).toHaveTextContent('+ Уведомления в Telegram');
    expect(dialog).toHaveTextContent('Снятые разрешения:');
    expect(dialog).toHaveTextContent('− Настройки плагина');
    expect(dialog).toHaveTextContent('Сохраняются:');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Обновить' }));
    await waitFor(() => expect(api.installPlugin).toHaveBeenCalledWith('sirena'));
  });
});
