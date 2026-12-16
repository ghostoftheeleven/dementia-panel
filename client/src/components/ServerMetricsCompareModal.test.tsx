import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type {
  MetricsRange,
  ResourceForecastItem,
  Server,
  ServerMetricsComparison,
  ServerMetricsComparisonItem,
  ServerMetricsPoint,
} from '../types';
import { api } from '../api';
import { ServerMetricsCompareModal } from './ServerMetricsCompareModal';

vi.mock('../api', () => ({
  api: {
    compareServerMetrics: vi.fn(),
  },
}));

const server = (id: number): Server =>
  ({
    id,
    name: `node-${id}`,
    host: `10.0.0.${id}`,
    remote_panel_id: null,
    status: 'online',
  }) as Server;

const point = (id: number, recorded_at: string): ServerMetricsPoint => ({
  cpu_percent: id === 1 ? 24.5 : 61.5,
  load_1m: 0.5,
  cpu_cores: 2,
  ram_total: 2 * 1024 * 1024 * 1024,
  ram_used: 1024 * 1024 * 1024,
  ram_free: 1024 * 1024 * 1024,
  ram_percent: id === 1 ? 50 : 70,
  disk_total: 20 * 1024 * 1024 * 1024,
  disk_used: 8 * 1024 * 1024 * 1024,
  disk_free: 12 * 1024 * 1024 * 1024,
  disk_percent: id === 1 ? 40 : 66,
  uptime_seconds: (14 * 24 + 6) * 3600,
  recorded_at,
});

const forecastItem = (patch: Partial<ResourceForecastItem> = {}): ResourceForecastItem => ({
  status: 'stable',
  current_percent: 40,
  slope_per_day: 0,
  days_to_90: null,
  days_to_100: null,
  confidence: 'medium',
  sample_days: 30,
  ...patch,
});

const item = (id: number): ServerMetricsComparisonItem => ({
  server_id: id,
  server_name: `node-${id}`,
  country: id === 1 ? 'de' : null,
  latest: point(id, '2026-12-01 18:00:00'),
  summary: {
    cpu_avg: id === 1 ? 31 : 41,
    cpu_max: id === 1 ? 81 : 91,
    ram_avg: id === 1 ? 55 : 65,
    ram_max: id === 1 ? 85 : 95,
    disk_avg: id === 1 ? 42 : 62,
    disk_max: id === 1 ? 72 : 82,
  },
  forecast: {
    disk: forecastItem({ status: 'growing', current_percent: 76, slope_per_day: 1.4, days_to_90: 12, days_to_100: 19 }),
    ram: forecastItem(),
    cpu: forecastItem(),
  },
  points: [
    point(id, '2026-12-01 17:00:00'),
    point(id, '2026-12-01 18:00:00'),
  ],
});

const comparisonFor = (ids: number[], range: MetricsRange): ServerMetricsComparison => ({
  range,
  granularity: range === '1h' || range === '6h' || range === '24h' ? 'raw' : range === '7d' ? '5m' : range === '30d' ? '1h' : '6h',
  servers: ids.map(item),
});

describe('ServerMetricsCompareModal', () => {
  beforeEach(() => {
    vi.mocked(api.compareServerMetrics)
      .mockReset()
      .mockImplementation(async (ids: number[], range: MetricsRange = '24h') => comparisonFor(ids, range));
  });

  it('загружает сравнение, переключает метрику и период, показывает сводку', async () => {
    render(<ServerMetricsCompareModal servers={[server(1), server(2)]} onClose={vi.fn()} />);

    await waitFor(() => expect(api.compareServerMetrics).toHaveBeenCalledWith([1, 2], '24h'));
    expect(await screen.findByRole('img', { name: 'График сравнения: ЦП' })).toBeInTheDocument();
    expect(screen.getByText('24.5%')).toBeInTheDocument();
    expect(screen.getByText('31.0%')).toBeInTheDocument();
    expect(screen.getByText('81.0%')).toBeInTheDocument();
    expect(screen.getAllByText('90% через ~12 д').length).toBeGreaterThan(0);
    expect(screen.getAllByText('14 д 6 ч').length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button', { name: 'ОЗУ' }));
    expect(screen.getByRole('img', { name: 'График сравнения: ОЗУ' })).toBeInTheDocument();
    expect(screen.getByText('50.0%')).toBeInTheDocument();
    expect(screen.getByText('55.0%')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '30д' }));
    await waitFor(() => expect(api.compareServerMetrics).toHaveBeenLastCalledWith([1, 2], '30d'));
  });

  it('позволяет выбирать серверы и перезагружает сравнение', async () => {
    render(<ServerMetricsCompareModal servers={[server(1), server(2), server(3)]} onClose={vi.fn()} />);

    await waitFor(() => expect(api.compareServerMetrics).toHaveBeenCalledWith([1, 2, 3], '24h'));
    fireEvent.click(screen.getByRole('checkbox', { name: 'node-2' }));

    await waitFor(() => expect(api.compareServerMetrics).toHaveBeenLastCalledWith([1, 3], '24h'));
    expect(screen.getByText('2/6')).toBeInTheDocument();
  });

  it('ограничивает выбор шестью серверами', async () => {
    render(<ServerMetricsCompareModal servers={[1, 2, 3, 4, 5, 6, 7].map(server)} onClose={vi.fn()} />);

    const fifth = screen.getByRole('checkbox', { name: 'node-5' });
    const sixth = screen.getByRole('checkbox', { name: 'node-6' });
    const seventh = screen.getByRole('checkbox', { name: 'node-7' });
    expect(seventh).not.toBeDisabled();

    fireEvent.click(fifth);
    fireEvent.click(sixth);

    expect(seventh).toBeDisabled();
    expect(screen.getByText('6/6')).toBeInTheDocument();
  });
});
