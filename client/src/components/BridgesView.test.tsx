import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { BridgeLinks } from './BridgesView';
import { api } from '../api';
import type { Bridge, Server } from '../types';

vi.mock('../api', () => ({
  api: {
    setBridgeLinks: vi.fn(),
  },
}));

const bridge = {
  id: 7,
  name: 'bridge-ru',
  host: '198.51.100.7',
  ssh_port: 22,
  ssh_user: 'root',
  country: 'ru',
  status: 'online',
  installing: false,
  panel_forward: false,
  last_error: null,
  links: [],
} as unknown as Bridge;

const node = {
  id: 3,
  name: 'node-de',
  host: '203.0.113.3',
  awg_port: 51820,
  status: 'online',
  remote_panel_id: null,
} as unknown as Server;

describe('BridgeLinks', () => {
  it('при ошибке сохранения оставляет dirty и не вызывает onChanged; после успеха обновляет родителя', async () => {
    const onChanged = vi.fn();
    vi.mocked(api.setBridgeLinks).mockRejectedValueOnce(new Error('SSH недоступен'));
    render(<BridgeLinks bridge={bridge} servers={[node]} onChanged={onChanged} />);

    fireEvent.click(screen.getByRole('checkbox', { name: 'node-de' }));
    fireEvent.click(screen.getByRole('button', { name: /Применить на мосту/ }));

    await waitFor(() => expect(screen.getByText('SSH недоступен')).toBeInTheDocument());
    expect(screen.getByRole('button', { name: /Применить на мосту/ })).toBeInTheDocument();
    expect(onChanged).not.toHaveBeenCalled();
    expect(api.setBridgeLinks).toHaveBeenCalledWith(7, [{ server_id: 3, mode: 'main' }]);

    vi.mocked(api.setBridgeLinks).mockResolvedValueOnce({ success: true, bridge });
    fireEvent.click(screen.getByRole('button', { name: /Применить на мосту/ }));
    await waitFor(() => expect(screen.queryByRole('button', { name: /Применить на мосту/ })).toBeNull());
    expect(onChanged).toHaveBeenCalledTimes(1);
  });
});
