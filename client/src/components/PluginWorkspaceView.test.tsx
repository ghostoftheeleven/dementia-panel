import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import type { CatalogPluginItem } from '../types';
import { FeedbackProvider } from './ui/Feedback';
import { PluginWorkspaceView } from './PluginWorkspaceView';

vi.mock('../api', () => ({
  api: {
    getNodeUpdates: vi.fn().mockResolvedValue({
      settings: { auto_update: false, hour_utc: 3 },
      running: false,
      active_server: null,
      nodes: [],
    }),
    getServerPlugins: vi.fn().mockResolvedValue([]),
  },
}));

const awgPlugin: CatalogPluginItem = {
  id: 'amneziawg',
  name: 'AmneziaWG',
  short_description: 'VPN-ноды AmneziaWG 1.x / 3.x, подписки, мосты и импорт.',
  description: 'Полное описание',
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

function renderWorkspace(overrides: Partial<React.ComponentProps<typeof PluginWorkspaceView>> = {}) {
  const onSelectSection = vi.fn();
  const onOpenCatalog = vi.fn();
  render(
    <FeedbackProvider>
      <PluginWorkspaceView
        plugin={awgPlugin}
        activeSection="updates"
        servers={[]}
        bridges={[]}
        subscribers={[]}
        publicUrl={null}
        subscriptionBase={null}
        onSelectSection={onSelectSection}
        onOpenCatalog={onOpenCatalog}
        onOpenServer={vi.fn()}
        onSubscriptionUrlChange={vi.fn()}
        onChanged={vi.fn()}
        onAddSubscriber={vi.fn()}
        onEditSubscriber={vi.fn()}
        onShowSubscription={vi.fn()}
        onSubscriberUpdated={vi.fn()}
        onSubscriberDeleted={vi.fn()}
        {...overrides}
      />
    </FeedbackProvider>,
  );
  return { onSelectSection, onOpenCatalog };
}

describe('PluginWorkspaceView', () => {
  it('показывает собственное меню плагина AmneziaWG и рендерит «Обновления AmneziaWG» внутри него', async () => {
    const { onSelectSection, onOpenCatalog } = renderWorkspace({ activeSection: 'updates' });

    const menu = screen.getByRole('navigation', { name: 'Меню плагина AmneziaWG' });
    expect(within(menu).getAllByRole('button').map((b) => b.textContent)).toEqual([
      'Ноды AmneziaWG',
      'Пользователи и подписки',
      'Оформление подписки',
      'Мосты',
      'Партнёры',
      'Обновления образов',
    ]);

    expect(await screen.findByLabelText('Обновления AmneziaWG')).toBeInTheDocument();

    fireEvent.click(within(menu).getByRole('button', { name: 'Мосты' }));
    expect(onSelectSection).toHaveBeenCalledWith('bridges');

    fireEvent.click(screen.getByRole('button', { name: 'О плагине' }));
    expect(onOpenCatalog).toHaveBeenCalled();
  });

  it('скрывает административные пункты меню плагина в гостевом режиме', () => {
    renderWorkspace({ activeSection: 'subscribers', readOnly: true });
    const menu = screen.getByRole('navigation', { name: 'Меню плагина AmneziaWG' });
    expect(within(menu).queryByRole('button', { name: 'Оформление подписки' })).toBeNull();
    expect(within(menu).queryByRole('button', { name: 'Обновления образов' })).toBeNull();
    expect(within(menu).getByRole('button', { name: 'Мосты' })).toBeInTheDocument();
  });
});
