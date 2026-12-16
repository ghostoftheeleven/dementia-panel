import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UptimeView } from './UptimeView';
import { api } from '../api';
import type { UptimeMonitor, UptimeSettings } from '../types';

vi.mock('../api', () => ({
  api: {
    getUptime: vi.fn(),
    createUptimeMonitor: vi.fn(),
    updateUptimeMonitor: vi.fn(),
    deleteUptimeMonitor: vi.fn(),
    checkUptimeMonitor: vi.fn(),
    saveUptimeSettings: vi.fn(),
    scheduleUptimeMaintenance: vi.fn(),
    cancelUptimeMaintenance: vi.fn(),
    getUptimeIncidents: vi.fn(),
    getUptimeIncidentTimeline: vi.fn(),
  },
}));

const sampleMonitor = (patch: Partial<UptimeMonitor> = {}): UptimeMonitor => ({
  id: 1,
  name: 'Главный сайт',
  type: 'http',
  target: 'https://example.com',
  port: null,
  interval_sec: 60,
  timeout_ms: 10000,
  expected_status: 200,
  keyword: null,
  check_ssl: 1,
  server_id: null,
  notify_telegram: 1,
  enabled: 1,
  status: 'up',
  last_checked_at: '2026-12-12T10:00:00.000Z',
  last_latency_ms: 42,
  last_error: null,
  ssl_expires_at: null,
  ssl_days_remaining: null,
  fail_count: 0,
  uptime_24h: 100,
  uptime_7d: 100,
  uptime_30d: 100,
  avg_latency_24h: 42,
  maintenance_start: null,
  maintenance_end: null,
  recent_checks: [],
  ...patch,
});

const sampleData = (monitors: UptimeMonitor[] = [sampleMonitor()]): { monitors: UptimeMonitor[]; settings: UptimeSettings } => ({
  monitors,
  settings: {
    status_page_enabled: false,
    status_page_title: 'Статус сервисов',
  },
});

describe('UptimeView', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.getUptimeIncidents).mockResolvedValue({ items: [], total: 0 });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('загружает и отображает список мониторов, поддерживает ручную проверку', async () => {
    vi.mocked(api.getUptime).mockResolvedValue(sampleData());
    vi.mocked(api.checkUptimeMonitor).mockResolvedValue(sampleMonitor({ last_latency_ms: 19 }));

    render(<UptimeView servers={[]} />);
    expect(await screen.findByText('Главный сайт')).toBeInTheDocument();
    expect(screen.getByText('Доступен')).toBeInTheDocument();

    const checkBtn = screen.getByTitle('Проверить сейчас');
    fireEvent.click(checkBtn);
    await waitFor(() => expect(api.checkUptimeMonitor).toHaveBeenCalledWith(1));
  });

  it('создаёт новый HTTP-монитор через форму и очищает таймер при размонтировании', async () => {
    vi.mocked(api.getUptime).mockResolvedValue(sampleData([]));
    vi.mocked(api.createUptimeMonitor).mockResolvedValue(sampleMonitor({ id: 2, name: 'API' }));
    vi.mocked(api.checkUptimeMonitor).mockResolvedValue(sampleMonitor({ id: 2, name: 'API' }));

    const { unmount } = render(<UptimeView servers={[]} />);
    const addBtn = await screen.findByRole('button', { name: /Добавить проверку/i });
    fireEvent.click(addBtn);

    fireEvent.change(screen.getByLabelText(/Название/i), { target: { value: 'API' } });
    fireEvent.change(screen.getByLabelText(/URL/i), { target: { value: 'https://api.example.com/health' } });
    fireEvent.click(screen.getByRole('button', { name: /^Добавить$/i }));

    await waitFor(() => expect(api.createUptimeMonitor).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.createUptimeMonitor).mock.calls[0][0]).toMatchObject({
      name: 'API',
      type: 'http',
      target: 'https://api.example.com/health',
      port: null,
    });

    const callsBeforeUnmount = vi.mocked(api.getUptime).mock.calls.length;
    unmount();
    expect(vi.mocked(api.getUptime).mock.calls.length).toBe(callsBeforeUnmount);
  });

  it('скрывает кнопки изменения и добавления в режиме readOnly', async () => {
    vi.mocked(api.getUptime).mockResolvedValue(sampleData());
    render(<UptimeView servers={[]} readOnly />);
    expect(await screen.findByText('Главный сайт')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Добавить проверку/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Включить' })).not.toBeInTheDocument();
    expect(screen.queryByTitle('Проверить сейчас')).not.toBeInTheDocument();
    expect(screen.queryByTitle('Поставить на паузу')).not.toBeInTheDocument();
    expect(screen.queryByTitle('Запланировать обслуживание')).not.toBeInTheDocument();
    expect(screen.queryByTitle('Редактировать')).not.toBeInTheDocument();
    expect(screen.queryByTitle('Удалить')).not.toBeInTheDocument();
  });
});
