import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { api } from '../api';
import type { Overview, PanelEvent, Server } from '../types';
import { Inbox } from './Inbox';
import OverviewView from './OverviewView';

vi.mock('../api', () => ({ api: { getEvents: vi.fn(), getOverview: vi.fn() } }));
vi.mock('./ServersView', () => ({ PluginWidgetsRow: () => null }));

const props = { servers: [{ id: 7, name: 'Riga', indicator: 'bad' }] as Server[], subscribers: [], plugins: [], servicesOnly: false };
const data: Overview = {
  since: 0, hour: 2400, traffic: [{ hour: 2400, rx: 1024, tx: 1024 }, { hour: 2376, rx: 2048, tx: 0 }],
  monitors: { up: 1, total: 2 }, payments: [], services: [{ server_id: 7, plugin_id: 'sample', updated_at: '2026-12-15 10:00:00', status: 'stopped' }],
  backups: { enabled: false, last: null, verified: null, failed: false, verificationFailed: false },
};
beforeEach(() => {
  localStorage.clear();
  vi.mocked(api.getOverview).mockResolvedValue(data);
  vi.mocked(api.getEvents).mockResolvedValue({ items: [], total: 0 });
});

it('суммирует только видимый период и сохраняет раскладку отдельно для каждого пользователя', async () => {
  const first = render(<OverviewView {...props} owner="1" />);
  expect(await screen.findByText('2 KB')).toBeInTheDocument();
  fireEvent.click(screen.getByText('7 дн.'));
  expect(screen.getByText('4 KB')).toBeInTheDocument();
  expect(screen.getByText('Riga').closest('a')).toHaveAttribute('href', '#/servers/7');
  fireEvent.click(screen.getByText('Настроить'));
  fireEvent.click(screen.getByLabelText('Трафик локальных нод'));
  first.unmount();
  const again = render(<OverviewView {...props} owner="1" />);
  expect(screen.queryByText('Трафик локальных нод')).toBeNull();
  again.unmount();
  render(<OverviewView {...props} owner="2" />);
  expect(await screen.findByText('2 KB')).toBeInTheDocument();
});

it('сервисы показывают сохранённое состояние и ведут к нужному серверу', async () => {
  render(<OverviewView {...props} servicesOnly owner="1" />);
  expect((await screen.findByText('Остановлен')).closest('a')).toHaveAttribute('href', '#/servers/7');
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Другой' } });
  expect(screen.getByText('Ничего не найдено.')).toBeInTheDocument();
});

it('объединяет повторы по объекту, запоминает прочтение и не сохраняет текст сообщений', async () => {
  const items = [3, 2, 1].map(id => ({ id, level: 'error', type: 'server.down', entity_kind: 'server', entity_id: id > 1 ? '7' : '8', message: `Сообщение ${id}`, created_at: '2026-12-15 10:00:00' })) as PanelEvent[];
  vi.mocked(api.getEvents).mockResolvedValue({ items, total: 3 });
  render(<Inbox owner="1" />);
  fireEvent.click(await screen.findByLabelText('Уведомления: 2 непрочитанных'));
  expect(screen.getByText('Ошибка × 2')).toBeInTheDocument();
  fireEvent.click(screen.getByText('Прочитать все'));
  await waitFor(() => expect(screen.getByLabelText('Уведомления: 0 непрочитанных')).toBeInTheDocument());
  expect(localStorage.getItem('dementia.inbox.1')).not.toContain('Сообщение');
});
