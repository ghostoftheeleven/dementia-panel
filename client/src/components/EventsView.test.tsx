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
