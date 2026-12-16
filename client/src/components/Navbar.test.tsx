import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import type { AdminUser, CatalogPluginItem } from '../types';
import { Navbar } from './Navbar';
import { SubscribersList } from './SubscribersList';
import { FeedbackProvider } from './ui/Feedback';

vi.mock('../api', () => ({
  api: {
    getVersion: vi.fn().mockResolvedValue({ current: 'v0.0.0', check_enabled: false, update_available: false }),
    updateSubscriber: vi.fn(),
  },
}));

const admin = { id: 1, username: 'demo', role: 'admin' } as AdminUser;
const operator = { id: 0, username: 'ops', role: 'operator' } as AdminUser;

const awgPlugin: CatalogPluginItem = {
  id: 'amneziawg',
  name: 'AmneziaWG',
  short_description: 'VPN-ноды AmneziaWG',
  description: 'Описание',
  author: 'Dementia Team',
  category: 'vpn',
  version: '1.0.0',
  kind: 'builtin',
  changelog: [],
  repo_id: 'official',
  repo_name: 'Официальный каталог Dementia',
  repo_builtin: true,
  installed: true,
  enabled: true,
  installed_version: '1.0.0',
  update_available: false,
};

function setup(readOnly = false, installedCatalogPlugins: CatalogPluginItem[] = [], user: AdminUser = admin) {
  const props = {
    servers: [],
    bridges: [],
    subscribers: [],
    live: 'ws' as const,
    user,
    activeTab: 'servers' as const,
    readOnly,
    installedCatalogPlugins,
    onSelectTab: vi.fn(),
    onSelectPlugin: vi.fn(),
    onOpenCommandPalette: vi.fn(),
    onAddServer: vi.fn(),
    onAddSubscriber: vi.fn(),
    onOpenAccount: vi.fn(),
    onLogout: vi.fn(),
  };
  render(<Navbar {...props} />);
  return props;
}

describe('Navbar: разделение ядра панели и меню плагинов', () => {
  it('кнопка меню открывает панель только с разделами ядра; функции плагинов не мешаются в ядро', () => {
    const props = setup(false, [awgPlugin]);
    const toggle = screen.getByRole('button', { name: 'Меню разделов' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggle);

    const drawer = screen.getByRole('dialog', { name: 'Меню разделов' });
    const nav = within(drawer).getByRole('navigation', { name: 'Разделы панели (меню)' });
    expect(within(nav).getAllByRole('button').map((b) => b.textContent)).toEqual([
      'Обзор', 'Серверы', 'Мои сервисы', 'Мониторинг', 'Провайдеры', 'Каталог плагинов', 'Операции', 'События', 'Безопасность', 'Документация',
    ]);
    expect(within(nav).getByRole('button', { name: 'Серверы' })).toHaveAttribute('aria-current', 'page');
    // Функции AmneziaWG не лежат в навигации ядра
    expect(within(nav).queryByRole('button', { name: 'Мосты' })).toBeNull();
    expect(within(nav).queryByRole('button', { name: 'Пользователи и подписки' })).toBeNull();
    expect(within(nav).queryByRole('button', { name: 'Партнёры' })).toBeNull();

    // Установленный плагин находится в отдельном блоке «Плагины»
    const pluginsBox = within(drawer).getByLabelText('Плагины (меню)');
    fireEvent.click(within(pluginsBox).getByRole('button', { name: 'AmneziaWG' }));
    expect(props.onSelectPlugin).toHaveBeenCalledWith('amneziawg', 'nodes');
    expect(screen.queryByRole('dialog')).toBeNull();

    // Сводка панели и учётная запись тоже в меню
    fireEvent.click(toggle);
    const drawer2 = screen.getByRole('dialog', { name: 'Меню разделов' });
    expect(within(drawer2).getByLabelText('Сводка панели')).toBeInTheDocument();
    expect(within(drawer2).getByRole('button', { name: /Учётная запись/ })).toBeInTheDocument();
  });

  it('закрывается по Esc, крестику и тапу по затемнению', () => {
    setup();
    const toggle = screen.getByRole('button', { name: 'Меню разделов' });

    fireEvent.click(toggle);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.click(toggle);
    fireEvent.click(screen.getByRole('button', { name: 'Закрыть меню' }));
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.click(toggle);
    fireEvent.click(screen.getByRole('dialog'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('учётная запись из меню открывает окно и закрывает меню; выход доступен', () => {
    const props = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Меню разделов' }));
    fireEvent.click(screen.getByRole('button', { name: /Учётная запись demo/ }));
    expect(props.onOpenAccount).toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Меню разделов' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Выйти' }));
    expect(props.onLogout).toHaveBeenCalled();
  });

  it('у гостя в меню нет разделов настройки и учётной записи', () => {
    setup(true);
    fireEvent.click(screen.getByRole('button', { name: 'Меню разделов' }));
    const drawer = screen.getByRole('dialog');
    expect(within(drawer).queryByRole('button', { name: 'Безопасность' })).toBeNull();
    expect(within(drawer).queryByRole('button', { name: 'Провайдеры' })).toBeNull();
    expect(within(drawer).queryByRole('button', { name: 'Мониторинг' })).toBeNull();
    expect(within(drawer).queryByRole('button', { name: /Учётная запись/ })).toBeNull();
    expect(within(drawer).getByRole('button', { name: 'Документация' })).toBeEnabled();
  });


  it('оператору видны только разрешённые разделы и Сирена, без добавления ноды и учётной записи', () => {
    const sirena = { ...awgPlugin, id: 'sirena', name: 'Сирена', kind: 'runtime' as const };
    setup(false, [awgPlugin, sirena], operator);
    fireEvent.click(screen.getByRole('button', { name: 'Меню разделов' }));
    const drawer = screen.getByRole('dialog', { name: 'Меню разделов' });
    const nav = within(drawer).getByRole('navigation', { name: 'Разделы панели (меню)' });

    expect(within(nav).getAllByRole('button').map((b) => b.textContent)).toEqual([
      'Серверы', 'Мониторинг', 'Каталог плагинов', 'События', 'Документация',
    ]);
    expect(within(nav).queryByRole('button', { name: 'Провайдеры' })).toBeNull();
    expect(within(nav).queryByRole('button', { name: 'Безопасность' })).toBeNull();
    expect(within(nav).queryByRole('button', { name: 'Операции' })).toBeNull();

    const pluginsBox = within(drawer).getByLabelText('Плагины (меню)');
    expect(within(pluginsBox).getByRole('button', { name: 'Сирена' })).toBeInTheDocument();
    expect(within(pluginsBox).queryByRole('button', { name: 'AmneziaWG' })).toBeNull();
    expect(within(drawer).queryByRole('button', { name: /Учётная запись/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Добавить: Нода' })).toBeNull();
  });

  it('главное действие раздела в шапке подписано для скринридера', () => {
    const props = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Добавить: Нода' }));
    expect(props.onAddServer).toHaveBeenCalled();
  });

  it('показывает бейдж обновлений у каталога плагинов и кнопку быстрого перехода', () => {
    const props = setup(false, [{ ...awgPlugin, version: '1.1.0', update_available: true }]);
    const catalog = screen.getByRole('button', { name: /Каталог плагинов/ });
    expect(within(catalog).getByText('1')).toHaveClass('bg-info-soft', 'text-info', 'font-mono', 'tabular-nums');

    fireEvent.click(screen.getByRole('button', { name: /Быстрый переход/ }));
    expect(props.onOpenCommandPalette).toHaveBeenCalled();
  });

  it('показывает подвкладки серверов в сайдбаре и переключает выбранный сервер', () => {
    const onSelectTab = vi.fn();
    const onSelectServer = vi.fn();
    render(
      <Navbar
        servers={[{ id: 10, name: 'de-fra-01', status: 'uninstalled', monitor_status: 'online' } as any]}
        bridges={[]}
        subscribers={[]}
        live="ws"
        user={admin}
        activeTab="servers"
        selectedServerId={null}
        onSelectTab={onSelectTab}
        onSelectServer={onSelectServer}
        onAddServer={vi.fn()}
        onAddSubscriber={vi.fn()}
        onOpenAccount={vi.fn()}
        onLogout={vi.fn()}
      />,
    );
    const subtabs = screen.getByLabelText('Подвкладки серверов');
    expect(within(subtabs).getByTitle('В сети')).toHaveClass('bg-ok');
    fireEvent.click(within(subtabs).getByRole('button', { name: 'de-fra-01: В сети' }));
    expect(onSelectTab).toHaveBeenCalledWith('servers');
    expect(onSelectServer).toHaveBeenCalledWith(10);
  });

  it('показывает собственное подменю активного плагина AmneziaWG в сайдбаре и кнопку + Пользователь', () => {
    const onSelectPlugin = vi.fn();
    const onAddSubscriber = vi.fn();
    render(
      <Navbar
        servers={[]}
        bridges={[]}
        subscribers={[]}
        live="ws"
        user={admin}
        activeTab="plugin"
        activePluginId="amneziawg"
        activePluginSection="subscribers"
        installedCatalogPlugins={[awgPlugin]}
        onSelectTab={vi.fn()}
        onSelectPlugin={onSelectPlugin}
        onAddServer={vi.fn()}
        onAddSubscriber={onAddSubscriber}
        onOpenAccount={vi.fn()}
        onLogout={vi.fn()}
      />,
    );

    const submenu = screen.getByLabelText('Подменю плагина AmneziaWG');
    expect(within(submenu).getAllByRole('button').map((b) => b.textContent)).toEqual([
      'Ноды AmneziaWG',
      'Пользователи и подписки',
      'Оформление подписки',
      'Мосты',
      'Партнёры',
      'Обновления образов',
    ]);

    fireEvent.click(within(submenu).getByRole('button', { name: 'Обновления образов' }));
    expect(onSelectPlugin).toHaveBeenCalledWith('amneziawg', 'updates');

    fireEvent.click(screen.getByRole('button', { name: 'Добавить: Пользователь' }));
    expect(onAddSubscriber).toHaveBeenCalled();
  });

  it('без установленных плагинов не показывает блок «Плагины» и VPN-разделы', () => {
    render(
      <Navbar
        servers={[]}
        bridges={[]}
        subscribers={[]}
        live="ws"
        user={admin}
        activeTab="servers"
        installedCatalogPlugins={[]}
        onSelectTab={vi.fn()}
        onAddServer={vi.fn()}
        onAddSubscriber={vi.fn()}
        onOpenAccount={vi.fn()}
        onLogout={vi.fn()}
      />,
    );
    expect(screen.getByRole('button', { name: 'Серверы' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Каталог плагинов' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Установленные плагины')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Мосты' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Пользователи и подписки' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Партнёры' })).toBeNull();
  });
});

describe('SubscribersList на телефоне', () => {
  it('карточки пользователей с подпиской и действиями (таблица — для широкого экрана)', () => {
    const onShow = vi.fn();
    const sub = {
      id: 7, name: 'Иван', enabled: 1, suspended: false, expired: false, country: 'ru', traffic_limit: 0, traffic_used: 0, total_rx: 0, total_tx: 2048,
      expire_at: null, servers: [{ id: 1, name: 'Нидерланды' }],
    } as any;
    render(
      <FeedbackProvider>
        <SubscribersList subscribers={[sub]} onAddSubscriber={vi.fn()} onEditSubscriber={vi.fn()} onShowSubscription={onShow} onSubscriberUpdated={vi.fn()} onSubscriberDeleted={vi.fn()} />
      </FeedbackProvider>,
    );
    const cards = screen.getByRole('list', { name: 'Пользователи' });
    const card = within(cards).getByRole('listitem');
    expect(within(card).getByText('Иван')).toBeInTheDocument();
    expect(within(card).getByText('Нидерланды')).toBeInTheDocument();
    expect(within(card).getByText('Активен')).toBeInTheDocument();
    expect(within(card).getByRole('button', { name: 'Удалить «Иван»' })).toBeInTheDocument();
    fireEvent.click(within(card).getByRole('button', { name: /Подписка/ }));
    expect(onShow).toHaveBeenCalledWith(sub);
  });
});

it('показывает три выбранные кнопки в заданном порядке и оставляет меню', () => {
  const props = setup();
  render(<Navbar {...props} navigation={{ start: 'events', shortcuts: ['events', 'docs', 'uptime'], pinned: [] }}><main /></Navbar>);
  const nav = screen.getByRole('navigation', { name: 'Быстрые разделы' });
  expect(within(nav).getAllByRole('button').map(button => button.textContent)).toEqual(['События', 'Документация', 'Мониторинг', 'Ещё']);
});
