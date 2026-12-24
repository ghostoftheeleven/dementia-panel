import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { ResourceForecastItem, Server, ServerMetricsPoint, ServerResourceForecast } from '../types';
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

const forecastItem = (patch: Partial<ResourceForecastItem> = {}): ResourceForecastItem => ({
  status: 'stable',
  current_percent: 30,
  slope_per_day: 0,
  days_to_90: null,
  days_to_100: null,
  confidence: 'medium',
  sample_days: 30,
  ...patch,
});

const forecast = (disk: Partial<ResourceForecastItem> = {}): ServerResourceForecast => ({
  disk: forecastItem({ status: 'growing', current_percent: 76, slope_per_day: 1.4, days_to_90: 12, days_to_100: 19, ...disk }),
  ram: forecastItem(),
  cpu: forecastItem(),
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
    const sample = screen.getByRole('slider', { name: 'Замер ресурсов' });
    fireEvent.change(sample, { target: { value: '0' } });
    expect(screen.getByText('18.0%')).toBeInTheDocument();
    fireEvent.blur(sample);
    expect(screen.getByText('24.5%')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '7д' }));
    await waitFor(() => expect(api.getServerMetrics).toHaveBeenCalledWith(5, '7d'));
    fireEvent.click(screen.getByRole('button', { name: '30д' }));
    await waitFor(() => expect(api.getServerMetrics).toHaveBeenCalledWith(5, '30d'));
    fireEvent.click(screen.getByRole('button', { name: '1г' }));
    await waitFor(() => expect(api.getServerMetrics).toHaveBeenCalledWith(5, '1y'));
  });

  it('показывает swap, аптайм и прогноз диска', async () => {
    const metrics = point({
      uptime_seconds: (14 * 24 + 6) * 3600,
      swap_total: 4 * 1024 * 1024 * 1024,
      swap_used: 1024 * 1024 * 1024,
      swap_free: 3 * 1024 * 1024 * 1024,
      swap_percent: 25,
    });
    vi.mocked(api.getServerMetrics).mockResolvedValue({
      range: '24h',
      latest: metrics,
      points: [point({ recorded_at: '2026-12-01 17:00:00' }), metrics],
      forecast: forecast(),
    });

    render(<NodeResources server={server({ metrics })} />);

    expect(screen.getByText('аптайм 14 д 6 ч')).toBeInTheDocument();
    expect(screen.getByText('Swap')).toBeInTheDocument();
    expect(screen.getByText(/1 GB \/ 4 GB · своб\. 3 GB/)).toBeInTheDocument();
    const warning = await screen.findByText('Прогноз диска: 90% через ~12 д (+1.4%/сут)');
    expect(warning).toHaveClass('text-warn');
  });

  it('на длинном периоде нейтрально сообщает о недостатке истории для прогноза', async () => {
    vi.mocked(api.getServerMetrics).mockImplementation(async (_id, range = '24h') => ({
      range,
      latest: point(),
      points: [point(), point({ recorded_at: '2026-12-01 18:05:00' })],
      forecast: forecast({ status: 'insufficient_data', slope_per_day: null, days_to_90: null, days_to_100: null, sample_days: 2 }),
    }));

    render(<NodeResources server={server()} />);
    fireEvent.click(screen.getByRole('button', { name: '30д' }));

    expect(await screen.findByText('Недостаточно истории для прогноза диска')).toBeInTheDocument();
    expect(api.getServerMetrics).toHaveBeenCalledWith(5, '30d');
  });

  it('не отображается для ноды партнёра', () => {
    const { container } = render(<NodeResources server={server({ remote_panel_id: 2 })} />);
    expect(container.firstChild).toBeNull();
    expect(api.getServerMetrics).not.toHaveBeenCalled();
  });
});
