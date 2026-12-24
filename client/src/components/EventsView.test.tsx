import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { PanelEvent } from '../types';
import { EventsView } from './EventsView';

const api = vi.hoisted(() => ({
  getEvents: vi.fn(),
}));
vi.mock('../api', () => ({ api }));

const event = (id: number, patch: Partial<PanelEvent> = {}): PanelEvent => ({
  id,
  level: 'info',
  type: 'node.synced',
  message: `событие-${id}`,
  entity_kind: null,
  entity_id: null,
  created_at: new Date(2026, 0, id).toISOString(),
  ...patch,
});

beforeEach(() => {
  api.getEvents.mockReset();
});

describe('EventsView', () => {
  it('показывает warn и не ломает журнал при неизвестных уровнях плагина', async () => {
    api.getEvents.mockResolvedValue({ items: ['warn', 'notice', 'constructor'].map((level, i) => ({ ...event(i + 1), level })), total: 3 });
    render(<EventsView />);
    expect(await screen.findByText('Предупреждение')).toBeInTheDocument();
    expect(screen.getByText('событие-2')).toBeVisible();
    expect(screen.getByText('событие-3')).toBeVisible();
  });
  it('устаревший ответ не перезаписывает актуальный (быстрая смена уровня)', async () => {
    let firstResolve!: (value: { items: PanelEvent[]; total: number }) => void;
    const first = new Promise<{ items: PanelEvent[]; total: number }>((resolve) => {
      firstResolve = resolve;
    });
    api.getEvents
      .mockReturnValueOnce(first)
      .mockResolvedValue({ items: [event(2, { level: 'error' })], total: 1 });

    render(<EventsView />);
    // Запрос за всеми уровнями ещё не ответил, а пользователь уже выбрал «Ошибки» — он выполняется быстро
    fireEvent.change(screen.getByLabelText('Уровень событий'), { target: { value: 'error' } });
    await waitFor(() =>
      expect(api.getEvents).toHaveBeenLastCalledWith({ level: 'error', limit: 50, offset: 0 })
    );
    expect(await screen.findByText('событие-2')).toBeInTheDocument();

    // Запоздалый ответ на первый запрос приходит после и должен быть отброшен
    await act(async () => {
      firstResolve({ items: [event(1)], total: 1 });
      await first;
    });
    expect(screen.queryByText('событие-1')).toBeNull();
    expect(screen.getByText('событие-2')).toBeInTheDocument();
  });

  it('ищет по тексту и категории, экспортирует отфильтрованные события без чувствительных деталей', async () => {
    api.getEvents.mockResolvedValue({
      items: [
        event(1, { type: 'backup.created', message: 'Резервная копия загружена' }),
        event(2, { type: 'node.synced', message: 'Нода синхронизирована' }),
      ],
      total: 2,
    });
    const createObjectURL = vi.fn<(blob: Blob) => string>(() => 'blob:events');
    const revokeObjectURL = vi.fn<(url: string) => void>();
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, writable: true, value: createObjectURL });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, writable: true, value: revokeObjectURL });
    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    render(<EventsView />);
    expect(await screen.findByText('Резервная копия загружена')).toBeInTheDocument();
    expect(screen.getByText('Нода синхронизирована')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Поиск событий'), { target: { value: 'backup' } });
    expect(screen.getByText('Резервная копия загружена')).toBeInTheDocument();
    expect(screen.queryByText('Нода синхронизирована')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Экспорт JSON' }));
    expect(anchorClick).toHaveBeenCalledTimes(1);
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    const blob = createObjectURL.mock.calls[0][0] as Blob;
    const exported = JSON.parse(await blob.text()) as Array<Record<string, unknown>>;
    expect(exported).toHaveLength(1);
    expect(exported[0]).toEqual({
      type: 'backup.created',
      created_at: expect.any(String),
      level: 'info',
    });
    expect(Object.keys(exported[0]).sort()).toEqual(['created_at', 'level', 'type']);
    expect(exported[0]).not.toHaveProperty('message');
    expect(exported[0]).not.toHaveProperty('entity_kind');
    expect(exported[0]).not.toHaveProperty('entity_id');
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:events');
    anchorClick.mockRestore();
  });

  it('фильтрует загруженную ленту по периоду и сбрасывает время', async () => {
    const localMinute = (iso: string) => {
      const date = new Date(iso);
      const pad = (value: number) => String(value).padStart(2, '0');
      return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
    };
    api.getEvents.mockResolvedValue({
      items: [
        event(1, { message: 'До периода', created_at: '2026-01-10T09:59:59.000Z' }),
        event(2, { message: 'Внутри периода', created_at: '2026-01-10T10:00:30.000Z' }),
        event(3, { message: 'После периода', created_at: '2026-01-10T10:01:00.000Z' }),
      ],
      total: 3,
    });

    render(<EventsView />);
    expect(await screen.findByText('До периода')).toBeInTheDocument();
    expect(screen.getByText('Внутри периода')).toBeInTheDocument();
    expect(screen.getByText('После периода')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('События с'), { target: { value: localMinute('2026-01-10T10:00:00.000Z') } });
    fireEvent.change(screen.getByLabelText('События по'), { target: { value: localMinute('2026-01-10T10:00:00.000Z') } });

    expect(screen.queryByText('До периода')).toBeNull();
    expect(screen.getByText('Внутри периода')).toBeInTheDocument();
    expect(screen.queryByText('После периода')).toBeNull();
    expect(screen.getByText('Показано 1 из 3')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Сбросить время' }));
    expect(screen.getByText('До периода')).toBeInTheDocument();
    expect(screen.getByText('Внутри периода')).toBeInTheDocument();
    expect(screen.getByText('После периода')).toBeInTheDocument();
    expect(screen.getByText('Показано 3 из 3')).toBeInTheDocument();
  });

  it('показывает ошибку загрузки и повторяет запрос по кнопке', async () => {
    api.getEvents.mockRejectedValueOnce(new Error('Ошибка загрузки событий (HTTP 500)'));
    render(<EventsView />);

    expect(await screen.findByRole('alert')).toHaveTextContent('Ошибка загрузки событий');
    expect(api.getEvents).toHaveBeenCalledTimes(1);

    api.getEvents.mockResolvedValue({ items: [event(3)], total: 1 });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Повторить' }));
    });
    expect(await screen.findByText('событие-3')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
