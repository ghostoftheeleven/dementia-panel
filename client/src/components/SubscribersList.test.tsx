import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Subscriber, SubscriberTariff } from '../types';
import { api } from '../api';
import { FeedbackContext } from './ui/feedback-context';
import { SubscribersList } from './SubscribersList';

vi.mock('../api', () => ({
  api: {
    getSubscriberDiagnostics: vi.fn(),
    updateSubscriber: vi.fn(),
    resetSubscriberTraffic: vi.fn(),
    deleteSubscriber: vi.fn(),
    archiveSubscriber: vi.fn(),
    unarchiveSubscriber: vi.fn(),
    downloadSubscribersCsv: vi.fn(),
    getSubscriberTariffs: vi.fn(),
    getTariffTrash: vi.fn(),
    restoreTariff: vi.fn(),
    createSubscriberTariff: vi.fn(),
    updateSubscriberTariff: vi.fn(),
    deleteSubscriberTariff: vi.fn(),
    bulkExtendSubscribers: vi.fn(),
    getSubscriberHistory: vi.fn(),
  },
}));

const subscriber = (id: number, patch: Partial<Subscriber> = {}): Subscriber => ({
  id,
  name: `Пользователь ${id}`,
  token: `token-${id}`,
  enabled: 1,
  traffic_limit: 0,
  expire_at: null,
  created_at: '2026-01-01T00:00:00.000Z',
  suspended: false,
  expired: false,
  total_rx: 0,
  total_tx: 0,
  traffic_used: 0,
  peer_count: 0,
  server_ids: [],
  servers: [],
  country: null,
  archived: false,
  ...patch,
});

const tariff: SubscriberTariff = {
  id: 5,
  name: 'Базовый',
  days: 30,
  traffic_limit: 10 * 1024 ** 3,
  description: 'Месячный шаблон',
  sort_order: 1,
  created_at: '2026-01-01T00:00:00.000Z',
};

const renderList = (subscribers: Subscriber[], onSubscriberUpdated = vi.fn()) =>
  render(
    <FeedbackContext.Provider value={{ toast: vi.fn(), confirm: vi.fn(async () => true), alert: vi.fn(async () => {}) }}>
      <SubscribersList
        subscribers={subscribers}
        onAddSubscriber={vi.fn()}
        onEditSubscriber={vi.fn()}
        onShowSubscription={vi.fn()}
        onSubscriberUpdated={onSubscriberUpdated}
        onSubscriberDeleted={vi.fn()}
      />
    </FeedbackContext.Provider>,
  );

describe('SubscribersList', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.getSubscriberTariffs).mockResolvedValue([tariff]);
    vi.mocked(api.getSubscriberHistory).mockResolvedValue([]);
    vi.mocked(api.downloadSubscribersCsv).mockResolvedValue(undefined);
  });

  it('фильтрует по группе и переключает активных и архивных пользователей', () => {
    renderList([
      subscriber(1, { name: 'Иван', group_name: 'VIP', tags: ['ios'], notes: 'оплачен' }),
      subscriber(2, { name: 'Мария', group_name: 'Семья' }),
      subscriber(3, { name: 'Старый', archived: true }),
    ]);

    expect(screen.getAllByText('Иван').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Мария').length).toBeGreaterThan(0);
    expect(screen.queryByText('Старый')).toBeNull();

    fireEvent.change(screen.getByLabelText('Фильтр по группе'), { target: { value: 'VIP' } });
    expect(screen.getAllByText('Иван').length).toBeGreaterThan(0);
    expect(screen.queryByText('Мария')).toBeNull();

    fireEvent.change(screen.getByLabelText('Фильтр по группе'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: /Архив \(1\)/ }));
    expect(screen.queryByText('Иван')).toBeNull();
    expect(screen.getAllByText('Старый').length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button', { name: 'Активные' }));
    expect(screen.getAllByText('Иван').length).toBeGreaterThan(0);
  });

  it('ищет пользователя по метке и заметке', () => {
    renderList([
      subscriber(1, { name: 'Иван', tags: ['ios'] }),
      subscriber(2, { name: 'Мария', notes: 'оплата до пятницы' }),
    ]);

    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'ios' } });
    expect(screen.getAllByText('Иван').length).toBeGreaterThan(0);
    expect(screen.queryByText('Мария')).toBeNull();

    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'пятницы' } });
    expect(screen.queryByText('Иван')).toBeNull();
    expect(screen.getAllByText('Мария').length).toBeGreaterThan(0);
  });

  it('открывает модальное окно тарифных шаблонов', async () => {
    renderList([subscriber(1, { name: 'Иван' })]);

    fireEvent.click(screen.getByRole('button', { name: 'Тарифы' }));

    expect(await screen.findByRole('dialog', { name: 'Тарифные шаблоны' })).toBeInTheDocument();
    expect(await screen.findByText('Базовый')).toBeInTheDocument();
    expect(screen.getByText(/30 дн · 10 ГБ/)).toBeInTheDocument();
    expect(api.getSubscriberTariffs).toHaveBeenCalled();
  });

  it('восстанавливает удалённый тариф под новым именем', async () => {
    vi.mocked(api.getTariffTrash).mockResolvedValue([{ ...tariff, id: 33, deleted_at: '2026-12-16T00:00:00Z' }]);
    vi.mocked(api.restoreTariff).mockResolvedValue({ ...tariff, id: 34, name: 'Восстановленный' });
    renderList([subscriber(1, { name: 'Иван' })]);
    fireEvent.click(screen.getByRole('button', { name: 'Тарифы' }));
    await screen.findByText('Базовый');
    fireEvent.click(screen.getByText('Корзина за 30 дней'));
    fireEvent.change(await screen.findByLabelText(/Название для восстановления/), { target: { value: 'Восстановленный' } });
    fireEvent.click(screen.getByText('Восстановить'));
    expect(await screen.findByText('Восстановленный')).toBeVisible();
    expect(api.restoreTariff).toHaveBeenCalledWith(33, 'Восстановленный');
    expect(screen.getByText('Корзина пуста')).toBeVisible();
  });

  it('открывает карточку пользователя с историей лимитов', async () => {
    vi.mocked(api.getSubscriberHistory).mockResolvedValue([
      {
        id: 9,
        subscriber_id: 1,
        actor: 'admin',
        action: 'extend',
        old_traffic_limit: null,
        new_traffic_limit: null,
        old_expire_at: '2026-01-01T00:00:00.000Z',
        new_expire_at: '2026-01-31T00:00:00.000Z',
        note: 'Продление из карточки',
        created_at: '2026-01-02T10:00:00.000Z',
      },
    ]);
    renderList([
      subscriber(1, {
        name: 'Иван',
        group_name: 'VIP',
        tags: ['ios'],
        notes: 'важный клиент',
        traffic_limit: 10 * 1024 ** 3,
        traffic_used: 2 * 1024 ** 3,
      }),
    ]);

    fireEvent.click(screen.getAllByRole('button', { name: 'Карточка' })[0]);

    expect(await screen.findByRole('dialog', { name: 'Карточка пользователя Иван' })).toBeInTheDocument();
    expect(screen.getByText('важный клиент')).toBeInTheDocument();
    expect(screen.getAllByText('VIP').length).toBeGreaterThan(0);
    expect(await screen.findByText('Продление')).toBeInTheDocument();
    expect(screen.getByText('Продление из карточки')).toBeInTheDocument();
    expect(api.getSubscriberHistory).toHaveBeenCalledWith(1);
  });

  it('выполняет массовое продление выбранных пользователей', async () => {
    const ivan = subscriber(1, { name: 'Иван' });
    const updated = { ...ivan, expire_at: '2026-04-01T00:00:00.000Z' };
    const onSubscriberUpdated = vi.fn();
    vi.mocked(api.bulkExtendSubscribers).mockResolvedValue({ updated: 1, subscribers: [updated] });
    renderList([ivan], onSubscriberUpdated);

    fireEvent.click(screen.getAllByLabelText('Выбрать «Иван»')[0]);
    expect(screen.getByText('Выбрано: 1')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '+90 дн' }));
    fireEvent.click(screen.getByRole('button', { name: 'Применить' }));

    await waitFor(() => expect(api.bulkExtendSubscribers).toHaveBeenCalledWith({
      subscriber_ids: [1],
      days: 90,
    }));
    await waitFor(() => expect(onSubscriberUpdated).toHaveBeenCalledWith(updated));
  });

  it('скачивает CSV по кнопке экспорта', async () => {
    renderList([subscriber(1, { name: 'Иван' })]);

    fireEvent.click(screen.getByRole('button', { name: 'Экспорт CSV' }));

    await waitFor(() => expect(api.downloadSubscribersCsv).toHaveBeenCalledTimes(1));
  });
});
