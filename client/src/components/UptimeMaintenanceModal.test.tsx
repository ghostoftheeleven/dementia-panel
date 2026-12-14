import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api';
import type { UptimeMonitor } from '../types';
import { UptimeMaintenanceModal } from './UptimeMaintenanceModal';

vi.mock('../api', () => ({
  api: {
    scheduleUptimeMaintenance: vi.fn(),
  },
}));

const monitor = (patch: Partial<UptimeMonitor> = {}): UptimeMonitor => ({
  id: 1,
  name: 'API',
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
  last_checked_at: null,
  last_latency_ms: null,
  last_error: null,
  ssl_expires_at: null,
  ssl_days_remaining: null,
  fail_count: 0,
  uptime_24h: null,
  uptime_7d: null,
  uptime_30d: null,
  avg_latency_24h: null,
  maintenance_start: null,
  maintenance_end: null,
  recent_checks: [],
  ...patch,
});

const localInputValue = (date: Date): string => {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

describe('UptimeMaintenanceModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('планирует немедленное обслуживание без поля start', async () => {
    const updated = monitor({ maintenance_start: '2026-12-14T12:00:00.000Z', maintenance_end: '2026-12-14T13:30:00.000Z' });
    vi.mocked(api.scheduleUptimeMaintenance).mockResolvedValue(updated);
    const onSaved = vi.fn();

    render(<UptimeMaintenanceModal monitor={monitor()} onClose={() => {}} onSaved={onSaved} />);
    fireEvent.change(screen.getByLabelText(/Длительность/i), { target: { value: '90' } });
    fireEvent.click(screen.getByRole('button', { name: 'Запланировать' }));

    await waitFor(() => expect(api.scheduleUptimeMaintenance).toHaveBeenCalledWith(1, { minutes: 90 }));
    expect(vi.mocked(api.scheduleUptimeMaintenance).mock.calls[0][1]).not.toHaveProperty('start');
    expect(onSaved).toHaveBeenCalledWith(updated);
  });

  it('переводит будущее локальное время начала в ISO', async () => {
    vi.mocked(api.scheduleUptimeMaintenance).mockResolvedValue(monitor());
    const future = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
    future.setSeconds(0, 0);
    const inputValue = localInputValue(future);

    render(<UptimeMaintenanceModal monitor={monitor()} onClose={() => {}} onSaved={() => {}} />);
    fireEvent.click(screen.getByText('По расписанию'));
    fireEvent.change(screen.getByLabelText(/Начало \(локальное время\)/i), { target: { value: inputValue } });
    fireEvent.change(screen.getByLabelText(/Длительность/i), { target: { value: '45' } });
    fireEvent.click(screen.getByRole('button', { name: 'Запланировать' }));

    await waitFor(() => expect(api.scheduleUptimeMaintenance).toHaveBeenCalledWith(1, {
      minutes: 45,
      start: new Date(inputValue).toISOString(),
    }));
  });

  it('отклоняет дробную и слишком длинную длительность до запроса', async () => {
    render(<UptimeMaintenanceModal monitor={monitor()} onClose={() => {}} onSaved={() => {}} />);

    fireEvent.change(screen.getByLabelText(/Длительность/i), { target: { value: '1.5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Запланировать' }));
    expect(await screen.findByText('Длительность должна быть целым числом минут')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/Длительность/i), { target: { value: '10081' } });
    fireEvent.click(screen.getByRole('button', { name: 'Запланировать' }));
    expect(await screen.findByText(/от 1 до 10080 минут/i)).toBeInTheDocument();
    expect(api.scheduleUptimeMaintenance).not.toHaveBeenCalled();
  });
});
