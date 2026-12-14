import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api';
import type { UptimeIncident, UptimeIncidentTimelineEntry } from '../types';
import { UptimeIncidents } from './UptimeIncidents';

vi.mock('../api', () => ({
  api: {
    getUptimeIncidents: vi.fn(),
    getUptimeIncidentTimeline: vi.fn(),
  },
}));

const incident = (patch: Partial<UptimeIncident> = {}): UptimeIncident => ({
  id: 7,
  monitor_id: 3,
  name: 'API',
  opened_at: '2026-12-14T10:00:00.000Z',
  closed_at: null,
  maintenance: 1,
  reason: null,
  ...patch,
});

describe('UptimeIncidents', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.getUptimeIncidents).mockResolvedValue({ items: [incident()], total: 1 });
    vi.mocked(api.getUptimeIncidentTimeline).mockResolvedValue([]);
  });

  it('загружает открытые инциденты по умолчанию и запрашивает все без фильтра open', async () => {
    render(<UptimeIncidents />);

    expect(await screen.findByText('API')).toBeInTheDocument();
    expect(screen.getByText('Открыт')).toBeInTheDocument();
    expect(screen.getByText('Во время обслуживания')).toBeInTheDocument();
    expect(api.getUptimeIncidents).toHaveBeenLastCalledWith({ offset: 0, openOnly: true });

    fireEvent.click(screen.getByRole('button', { name: 'Все' }));
    await waitFor(() => expect(api.getUptimeIncidents).toHaveBeenLastCalledWith({ offset: 0, openOnly: false }));
  });

  it('показывает русскую хронологию и экспортирует только безопасные поля', async () => {
    const exportedEntries = [
      { at: '2026-12-14T10:00:00.000Z', kind: 'incident', state: 'opened' },
      { at: '2026-12-14T10:01:00.000Z', kind: 'check', state: 'down' },
      { at: '2026-12-14T10:05:00.000Z', kind: 'incident', state: 'recovered' },
    ];
    vi.mocked(api.getUptimeIncidentTimeline).mockResolvedValue(
      exportedEntries.map((entry) => ({ ...entry, target: 'https://secret.internal', error: 'пароль' })) as unknown as UptimeIncidentTimelineEntry[],
    );
    const createObjectURL = vi.fn<(blob: Blob) => string>(() => 'blob:incident');
    const revokeObjectURL = vi.fn<(url: string) => void>();
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, writable: true, value: createObjectURL });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, writable: true, value: revokeObjectURL });
    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    render(<UptimeIncidents />);
    fireEvent.click(await screen.findByRole('button', { name: 'Хронология' }));

    expect(await screen.findByText('Инцидент «API»')).toBeInTheDocument();
    expect(screen.getAllByText('Инцидент').length).toBeGreaterThan(0);
    expect(screen.getByText('Проверка')).toBeInTheDocument();
    expect(screen.getByText('инцидент открыт')).toBeInTheDocument();
    expect(screen.getByText('недоступен')).toBeInTheDocument();
    expect(screen.getByText('восстановлен')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Экспорт JSON' }));
    expect(anchorClick).toHaveBeenCalledTimes(1);
    const blob = createObjectURL.mock.calls[0][0] as Blob;
    const exported = JSON.parse(await blob.text()) as Array<Record<string, unknown>>;
    expect(exported).toEqual(exportedEntries);
    expect(exported.every((entry) => !('target' in entry) && !('error' in entry))).toBe(true);

    anchorClick.mockRestore();
  });
});
