import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { SubscribersList } from './SubscribersList';
import type { Subscriber } from '../types';
import { FeedbackContext } from './ui/feedback-context';

vi.mock('../api', () => ({
  api: {
    getSubscriberDiagnostics: vi.fn().mockResolvedValue({
      reasons: [], remaining: null, nodes: [
        { id: 1, name: 'Север', bridge: 'Восток', direct: true, needs_sync: 1 },
        { id: 2, name: 'Юг', reason: 'Клиент выключен' },
      ],
    }),
  },
}));

it('показывает маршрут и причины исключения, ищет по всем страницам', async () => {
  const alert = vi.fn();
  const subscribers = Array.from({ length: 51 }, (_, id) => ({
    id, name: 'Пользователь ' + id, enabled: 1, servers: [], total_rx: 0, total_tx: 0,
  } as unknown as Subscriber));
  render(<FeedbackContext.Provider value={{alert, confirm: vi.fn(), toast: vi.fn()}}>
    <SubscribersList subscribers={subscribers} onAddSubscriber={vi.fn()} onEditSubscriber={vi.fn()}
      onShowSubscription={vi.fn()} onSubscriberUpdated={vi.fn()} onSubscriberDeleted={vi.fn()} />
  </FeedbackContext.Provider>);
  expect(screen.queryByText('Пользователь 50')).toBeNull();
  fireEvent.change(screen.getByRole('searchbox'), {target: {value: 'Пользователь 50'}});
  fireEvent.click(screen.getAllByLabelText('Диагностика «Пользователь 50»')[0]);
  await waitFor(() => expect(alert).toHaveBeenCalledTimes(1));
  const message = alert.mock.calls[0][0];
  expect(message).toContain('Мост «Восток»');
  expect(message).toContain('неприменённые изменения');
  expect(message).toContain('Клиент выключен');
});
