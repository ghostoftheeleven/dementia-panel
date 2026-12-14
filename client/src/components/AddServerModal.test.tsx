import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { AddServerModal } from './AddServerModal';
import { api } from '../api';

vi.mock('../api', () => ({
  api: {
    createServer: vi.fn(),
    updateServer: vi.fn(),
  },
}));

const renderModal = () =>
  render(<AddServerModal isOpen onClose={vi.fn()} onServerAdded={vi.fn()} />);

describe('AddServerModal accessibility', () => {
  it('связывает подписи с полями сервера и SSH-аутентификации', () => {
    renderModal();

    expect(screen.getByLabelText('Название сервера')).toHaveAttribute('type', 'text');
    expect(screen.getByLabelText('IP адрес / Хост')).toHaveAttribute('type', 'text');
    expect(screen.getByLabelText('SSH Порт')).toHaveAttribute('type', 'number');
    expect(screen.getByLabelText('Пользователь SSH')).toHaveAttribute('type', 'text');
    expect(screen.getByLabelText('Пароль SSH')).toHaveAttribute('type', 'password');

    fireEvent.click(screen.getByRole('button', { name: 'SSH Ключ' }));
    expect(screen.getByRole('button', { name: 'SSH Ключ' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByLabelText('Приватный ключ SSH')).toBeInTheDocument();
  });

  it('объявляет ошибку сохранения для скринридера', async () => {
    vi.mocked(api.createServer).mockRejectedValueOnce(new Error('SSH недоступен'));
    renderModal();

    fireEvent.change(screen.getByLabelText('Название сервера'), { target: { value: 'node-1' } });
    fireEvent.change(screen.getByLabelText('IP адрес / Хост'), { target: { value: '203.0.113.10' } });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить сервер' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('SSH недоступен');
  });
});
