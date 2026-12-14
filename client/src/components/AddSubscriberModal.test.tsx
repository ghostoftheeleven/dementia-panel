import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Server } from '../types';
import { AddSubscriberModal } from './AddSubscriberModal';
import { api } from '../api';

vi.mock('../api', () => ({
  api: {
    createSubscriber: vi.fn(),
    updateSubscriber: vi.fn(),
  },
}));

const server = (id: number, patch: Partial<Server> = {}): Server =>
  ({
    id,
    name: `node-${id}`,
    host: `10.0.0.${id}`,
    awg_port: 51820 + id,
    status: 'online',
    remote_panel_name: null,
    ...patch,
  }) as Server;

const renderModal = (servers = [server(1), server(2, { status: 'offline' })]) =>
  render(
    <AddSubscriberModal
      isOpen
      servers={servers}
      editingSubscriber={null}
      onClose={vi.fn()}
      onSaved={vi.fn()}
    />
  );

describe('AddSubscriberModal accessibility', () => {
  it('связывает подписи с полями пользователя и страны', () => {
    renderModal();

    expect(screen.getByLabelText('Имя пользователя / Клиента')).toHaveAttribute('type', 'text');
    expect(screen.getByLabelText('Лимит трафика, ГБ')).toHaveAttribute('type', 'number');
    expect(screen.getByLabelText('Действует до')).toHaveAttribute('type', 'date');
    expect(screen.getByLabelText('Страна пользователя')).toBeInTheDocument();
  });

  it('выбирает отдельные ноды нативными фокусируемыми checkbox', () => {
    renderModal();

    const group = screen.getByRole('group', { name: /Доступные ноды/ });
    const onlineNode = within(group).getByRole('checkbox', { name: 'node-1' });
    const offlineNode = within(group).getByRole('checkbox', { name: 'node-2' });

    expect(onlineNode.tagName).toBe('INPUT');
    expect(onlineNode).toHaveAttribute('type', 'checkbox');
    expect(onlineNode).toBeChecked();
    fireEvent.click(onlineNode);
    expect(onlineNode).not.toBeChecked();

    offlineNode.focus();
    expect(offlineNode).toHaveFocus();
    expect(offlineNode).not.toBeChecked();
    fireEvent.click(offlineNode);
    expect(offlineNode).toBeChecked();
  });

  it('объявляет ошибку сохранения для скринридера', async () => {
    vi.mocked(api.createSubscriber).mockRejectedValueOnce(new Error('Нода недоступна'));
    renderModal();

    fireEvent.change(screen.getByLabelText('Имя пользователя / Клиента'), { target: { value: 'Иван' } });
    fireEvent.click(screen.getByRole('button', { name: 'Создать подписку' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Нода недоступна');
  });
});
