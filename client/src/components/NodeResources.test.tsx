import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { Server, ServerMetricsPoint } from '../types';
import { NodeResources } from './NodeResources';
import { api } from '../api';

vi.mock('../api', () => ({
  api: {
    getServerMetrics: vi.fn(),
  },
}));

const point = (patch: Partial<ServerMetricsPoint> = {}): ServerMetricsPoint => ({
  cpu_percent: 24.5,
  load_1m: 0.42,
  cpu_cores: 2,
  ram_total: 2 * 1024 * 1024 * 1024,
  ram_used: 1024 * 1024 * 1024,
  ram_free: 1024 * 1024 * 1024,
  ram_percent: 50,
  disk_total: 20 * 1024 * 1024 * 1024,
  disk_used: 6 * 1024 * 1024 * 1024,
  disk_free: 14 * 1024 * 1024 * 1024,
  disk_percent: 30,
  recorded_at: '2026-12-01 18:00:00',
  ...patch,
});

const server = (patch: Partial<Server> = {}): Server =>
  ({
    id: 5,
    name: 'de-fra-01',
    host: '10.0.0.5',
    status: 'online',
    remote_panel_id: null,
    metrics: point(),
    ...patch,
  }) as Server;

describe('NodeResources', () => {
  beforeEach(() => {
    vi.mocked(api.getServerMetrics).mockReset();
  });

  it('показывает ЦП, ОЗУ, диск, график истории и переключает период', async () => {
    vi.mocked(api.getServerMetrics).mockResolvedValue({
      range: '24h',
      latest: point(),
      points: [
        point({ cpu_percent: 18, recorded_at: '2026-12-01 17:00:00' }),
        point({ cpu_percent: 24.5, recorded_at: '2026-12-01 18:00:00' }),
      ],
    });

    render(<NodeResources server={server()} />);

    expect(screen.getByText('24.5%')).toBeInTheDocument();
    expect(screen.getByText('50.0%')).toBeInTheDocument();
    expect(screen.getByText('30.0%')).toBeInTheDocument();
    const chart = await screen.findByRole('img', { name: 'График загрузки ЦП, ОЗУ и диска' });
    expect(chart).toBeInTheDocument();
    expect(chart).toHaveClass('w-full');
    expect(chart).toHaveAttribute('preserveAspectRatio', 'none');

    fireEvent.click(screen.getByRole('button', { name: '7д' }));
    await waitFor(() => expect(api.getServerMetrics).toHaveBeenCalledWith(5, '7d'));
  });

  it('не отображается для ноды партнёра', () => {
    const { container } = render(<NodeResources server={server({ remote_panel_id: 2 })} />);
    expect(container.firstChild).toBeNull();
    expect(api.getServerMetrics).not.toHaveBeenCalled();
  });
});
