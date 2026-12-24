import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { UptimeMaintenanceStatus } from './UptimeMaintenanceStatus';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UptimeView } from './UptimeView';
import { api } from '../api';
import type { StatusAnnouncement, UptimeMonitor, UptimeSettings } from '../types';
import { FeedbackContext } from './ui/feedback-context';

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
    getMonitorRevisions: vi.fn(),
    restoreMonitor: vi.fn(),
    getStatusAnnouncements: vi.fn(),
    createStatusAnnouncement: vi.fn(),
    updateStatusAnnouncement: vi.fn(),
    deleteStatusAnnouncement: vi.fn(),
  },
}));

const sampleMonitor = (patch: Partial<UptimeMonitor> = {}): UptimeMonitor => ({
  id: 1,
  name: 'Главный сайт',
  component_group: null,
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

const sampleAnnouncement = (patch: Partial<StatusAnnouncement> = {}): StatusAnnouncement => ({
  id: 1,
  kind: 'maintenance',
  severity: 'warn',
  title: 'Работы в центре обработки данных',
  body: 'Возможны кратковременные перерывы.',
  starts_at: '2027-01-10T02:00:00.000Z',
  ends_at: '2027-01-10T04:00:00.000Z',
  active: 1,
  created_at: '2026-12-12T10:00:00.000Z',
  ...patch,
});

const sampleData = (
  monitors: UptimeMonitor[] = [sampleMonitor()],
  settings: Partial<UptimeSettings> = {},
): { monitors: UptimeMonitor[]; settings: UptimeSettings } => ({
  monitors,
  settings: {
    status_page_enabled: false,
    status_page_title: 'Статус сервисов',
    ...settings,
  },
});

describe('UptimeView', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.getUptimeIncidents).mockResolvedValue({ items: [], total: 0 });
    vi.mocked(api.getStatusAnnouncements).mockResolvedValue([]);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('останавливает отсчёт после окончания работ', () => {
    vi.useFakeTimers();
    const now = Date.now();
    render(<UptimeMaintenanceStatus start={new Date(now + 1000).toISOString()} end={new Date(now + 3000).toISOString()} />);
    expect(screen.getByText('Обслуживание запланировано')).toBeInTheDocument();
    act(() => { vi.advanceTimersByTime(1000); });
    expect(screen.getByText('Идёт обслуживание')).toBeInTheDocument();
    act(() => { vi.advanceTimersByTime(2000); });
    expect(screen.getByText('Обслуживание завершено')).toBeInTheDocument();
    expect(vi.getTimerCount()).toBe(0);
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

  it('создаёт новый HTTP-монитор с группой статус-страницы и очищает таймер при размонтировании', async () => {
    vi.mocked(api.getUptime).mockResolvedValue(sampleData([]));
    vi.mocked(api.createUptimeMonitor).mockResolvedValue(sampleMonitor({ id: 2, name: 'API' }));
    vi.mocked(api.checkUptimeMonitor).mockResolvedValue(sampleMonitor({ id: 2, name: 'API' }));

    const { unmount } = render(<UptimeView servers={[]} />);
    const addBtn = await screen.findByRole('button', { name: /Добавить проверку/i });
    fireEvent.click(addBtn);

    const dialog = screen.getByRole('dialog', { name: 'Новая проверка доступности' });
    fireEvent.change(within(dialog).getByLabelText(/^Название$/i), { target: { value: 'API' } });
    fireEvent.change(within(dialog).getByLabelText(/^URL$/i), { target: { value: 'https://api.example.com/health' } });
    fireEvent.change(within(dialog).getByLabelText(/Группа на статус-странице/i), { target: { value: 'VPN-ноды' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /^Добавить$/i }));

    await waitFor(() => expect(api.createUptimeMonitor).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.createUptimeMonitor).mock.calls[0][0]).toMatchObject({
      name: 'API',
      type: 'http',
      target: 'https://api.example.com/health',
      port: null,
      component_group: 'VPN-ноды',
    });

    const callsBeforeUnmount = vi.mocked(api.getUptime).mock.calls.length;
    unmount();
    expect(vi.mocked(api.getUptime).mock.calls.length).toBe(callsBeforeUnmount);
  });

  it('показывает ссылки на визуальную страницу, RSS и JSON при включённом публичном статусе', async () => {
    vi.mocked(api.getUptime).mockResolvedValue(sampleData([], { status_page_enabled: true }));

    render(<UptimeView servers={[]} />);

    const pageLink = await screen.findByRole('link', { name: /Открыть страницу/i });
    expect(pageLink).toHaveAttribute('href', '/status');
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    fireEvent.click(screen.getByRole('button', { name: 'Копировать URL' }));
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/status`);
    expect(screen.getByRole('link', { name: /RSS/i })).toHaveAttribute('href', '/api/uptime/public.rss');
    expect(screen.getByRole('link', { name: /JSON/i })).toHaveAttribute('href', '/api/uptime/public');
  });

  it('создаёт плановые работы для публичной статус-страницы', async () => {
    vi.mocked(api.getUptime).mockResolvedValue(sampleData([], { status_page_enabled: true }));
    vi.mocked(api.createStatusAnnouncement).mockResolvedValue(sampleAnnouncement({ id: 7 }));

    render(<UptimeView servers={[]} />);
    const card = await screen.findByRole('region', { name: 'Объявления и плановые работы' });
    fireEvent.click(within(card).getByRole('button', { name: /^Добавить$/i }));

    fireEvent.change(within(card).getByLabelText(/^Тип$/i), { target: { value: 'maintenance' } });
    fireEvent.change(within(card).getByLabelText(/Важность/i), { target: { value: 'warn' } });
    fireEvent.change(within(card).getByLabelText(/Заголовок/i), { target: { value: 'Работы в центре обработки данных' } });
    fireEvent.change(within(card).getByLabelText(/^Текст$/i), { target: { value: 'Возможны кратковременные перерывы.' } });
    fireEvent.change(within(card).getByLabelText(/Начало/i), { target: { value: '2027-01-10T02:00' } });
    fireEvent.change(within(card).getByLabelText(/Окончание/i), { target: { value: '2027-01-10T04:00' } });
    fireEvent.click(within(card).getByRole('button', { name: /Опубликовать/i }));

    await waitFor(() => expect(api.createStatusAnnouncement).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.createStatusAnnouncement).mock.calls[0][0]).toEqual({
      kind: 'maintenance',
      severity: 'warn',
      title: 'Работы в центре обработки данных',
      body: 'Возможны кратковременные перерывы.',
      starts_at: new Date('2027-01-10T02:00').toISOString(),
      ends_at: new Date('2027-01-10T04:00').toISOString(),
      active: true,
    });
    expect(await within(card).findByText('Работы в центре обработки данных')).toBeInTheDocument();
  });

  it('переключает видимость объявления и удаляет его после подтверждения', async () => {
    vi.mocked(api.getUptime).mockResolvedValue(sampleData([], { status_page_enabled: true }));
    vi.mocked(api.getStatusAnnouncements).mockResolvedValue([sampleAnnouncement()]);
    vi.mocked(api.updateStatusAnnouncement).mockResolvedValue(sampleAnnouncement({ active: 0 }));
    vi.mocked(api.deleteStatusAnnouncement).mockResolvedValue({ ok: true });
    const feedback = {
      toast: vi.fn(),
      confirm: vi.fn().mockResolvedValue(true),
      alert: vi.fn().mockResolvedValue(undefined),
    };

    render(
      <FeedbackContext.Provider value={feedback}>
        <UptimeView servers={[]} />
      </FeedbackContext.Provider>,
    );

    const card = await screen.findByRole('region', { name: 'Объявления и плановые работы' });
    fireEvent.click(within(card).getByRole('button', { name: 'Скрыть «Работы в центре обработки данных»' }));
    await waitFor(() => expect(api.updateStatusAnnouncement).toHaveBeenCalledWith(1, { active: false }));

    fireEvent.click(within(card).getByRole('button', { name: 'Удалить «Работы в центре обработки данных»' }));
    await waitFor(() => expect(api.deleteStatusAnnouncement).toHaveBeenCalledWith(1));
    expect(feedback.confirm).toHaveBeenCalled();
  });

  it('скрывает кнопки изменения и добавления в режиме readOnly', async () => {
    vi.mocked(api.getUptime).mockResolvedValue(sampleData());
    render(<UptimeView servers={[]} readOnly />);
    expect(await screen.findByText('Главный сайт')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Добавить проверку/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Включить' })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Объявления и плановые работы' })).not.toBeInTheDocument();
    expect(screen.queryByTitle('Проверить сейчас')).not.toBeInTheDocument();
    expect(screen.queryByTitle('Поставить на паузу')).not.toBeInTheDocument();
    expect(screen.queryByTitle('Запланировать обслуживание')).not.toBeInTheDocument();
    expect(screen.queryByTitle('Редактировать')).not.toBeInTheDocument();
    expect(screen.queryByTitle('Удалить')).not.toBeInTheDocument();
  });
});
