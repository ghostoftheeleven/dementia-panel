// @vitest-environment-options {"url":"https://panel.example/"}
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { hostsApi, type AgentJob } from '../api/hosts';
import { AgentManagementPanel } from './AgentManagementPanel';
import { FeedbackProvider } from './ui/Feedback';

vi.mock('../api/hosts', () => ({ hostsApi: { management: vi.fn(), createNode: vi.fn(), helper: vi.fn(), enqueue: vi.fn() } }));
const host = { id: 8, name: 'node', hostname: 'beta', kind: 'agent' as const, lastSeen: '', online: true,
  metrics: null, serverIds: [9], intervalSeconds: 20, desiredRevision: 1, appliedRevision: 1 };
const service = { serverId: 9, pluginId: 'amneziawg', name: 'AmneziaWG', container: 'awg0' };
const info = { connected: true, helper: true, services: [service], jobs: [] };
const job: AgentJob = { id: 'a', createdAt: Date.now(), expiresAt: Date.now()+10000, action: 'stop', result: null,
  serverId: 9, pluginId: 'amneziawg', target: 'awg0', state: 'queued' };

function open() {
  render(<FeedbackProvider><AgentManagementPanel host={host} names={new Map([[9,'Test']])} busy={false} /></FeedbackProvider>);
  expect(hostsApi.management).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Плагины и задания'));
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(hostsApi.management).mockResolvedValue(info);
});

it('требует подтверждения остановки и блокирует повтор до обновления очереди', async () => {
  vi.mocked(hostsApi.management).mockResolvedValueOnce({ ...info, connected: false }).mockResolvedValue({ ...info, jobs: [job] });
  open();
  const stop = await screen.findByText('Остановить');
  fireEvent.click(stop);
  const dialog = within(await screen.findByRole('dialog'));
  expect(dialog.getByText(/до подключения агента/)).toBeVisible();
  expect(hostsApi.enqueue).not.toHaveBeenCalled();
  fireEvent.click(dialog.getByText('Остановить'));
  fireEvent.click(stop);
  expect(await screen.findByText('В очереди')).toBeVisible();
  expect(stop).toBeDisabled();
  expect(hostsApi.enqueue).toHaveBeenCalledTimes(1);
  expect(hostsApi.enqueue).toHaveBeenCalledWith(8, service, 'stop');
});

it('не отправляет команду при отмене и предлагает проверить неизвестный исход', async () => {
  vi.mocked(hostsApi.management).mockResolvedValue({ ...info, jobs: [{ ...job, state: 'unknown' }] });
  open();
  fireEvent.click(await screen.findByText('Перезапустить'));
  fireEvent.click(within(await screen.findByRole('dialog')).getByText('Отмена'));
  await waitFor(() => expect(screen.getByText('Проверить')).toBeEnabled());
  expect(hostsApi.enqueue).not.toHaveBeenCalled();
  expect(screen.getByText(/Проверьте состояние службы/)).toBeVisible();
  fireEvent.click(screen.getByText('Проверить'));
  expect(hostsApi.enqueue).toHaveBeenCalledWith(8, service, 'status');
});

it('для старого агента отключает действия и выдаёт команду только по запросу', async () => {
  vi.mocked(hostsApi.management).mockResolvedValue({ ...info, helper: false, services: [service,
    { ...service, pluginId: 'bad;command', container: 'bogus' }] });
  vi.mocked(hostsApi.helper).mockResolvedValue({ command: 'installer.sh' });
  open();
  expect((await screen.findAllByText('Запустить'))[0]).toBeDisabled();
  fireEvent.click(screen.getByText('Настроить управление на сервере'));
  fireEvent.click(screen.getByText('Отдельные разрешения для существующих служб'));
  expect(screen.getByText('sudo velafall-agent-helper allow amneziawg awg0')).toBeVisible();
  expect(screen.queryByText(/bad;command/)).toBeNull();
  expect(hostsApi.helper).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Получить команду'));
  expect(await screen.findByText('installer.sh')).toBeVisible();
  expect(hostsApi.helper).toHaveBeenCalledWith(8, 'https://panel.example');
});

it('управляет службой systemd без SSH по локальному разрешению', async () => {
  const local = { serverId: 0, pluginId: 'sirena', name: 'Sirena', container: 'velafall-sirena.service' };
  vi.mocked(hostsApi.management).mockResolvedValue({ ...info, services: [local] });
  render(<FeedbackProvider><AgentManagementPanel host={{ ...host, serverIds: [] }} names={new Map()} busy={false} /></FeedbackProvider>);
  fireEvent.click(screen.getByText('Плагины и задания'));
  expect(await screen.findByText(/Локальное разрешение/)).toBeVisible();
  fireEvent.click(screen.getByText('Проверить'));
  expect(hostsApi.enqueue).toHaveBeenCalledWith(8, local, 'status');
});

it('предлагает создание ноды без SSH только после подключения исполнителя', async () => {
  const worker = {pluginId:'amneziawg',name:'AmneziaWG',protocol:'awg',commit:'a'.repeat(40),
    sha256:'b'.repeat(64),ready:true,servers:[]};
  vi.mocked(hostsApi.management).mockResolvedValue({...info, autoPlugins:true, workers:[worker]});
  vi.mocked(hostsApi.createNode).mockResolvedValue({id:17});
  open();
  fireEvent.click(await screen.findByText(/Настроить через агент/));
  expect(screen.queryByText(/sudo velafall-agent-helper|Получить команду/)).toBeNull();
  fireEvent.change(screen.getByLabelText('Название ноды'), {target:{value:'Node 17'}});
  fireEvent.change(screen.getByLabelText('Публичный IP или домен'), {target:{value:'node.example.org'}});
  fireEvent.click(screen.getByText('Добавить ноду без SSH'));
  const dialog = within(await screen.findByRole('dialog'));
  expect(hostsApi.createNode).not.toHaveBeenCalled();
  fireEvent.click(dialog.getByText('Использовать агент'));
  await waitFor(() => expect(hostsApi.createNode).toHaveBeenCalledWith(8,worker,'Node 17','node.example.org'));
});

it('готовит локальные разрешения только для выбранного плагина и допустимой цели', async () => {
  vi.mocked(hostsApi.management).mockResolvedValue({...info, services: [], plugins: [
    {pluginId: 'sirena', name: 'Sirena'}, {pluginId: 'privatebin', name: 'PrivateBin'},
  ]});
  open();
  fireEvent.click(await screen.findByText('Настроить управление на сервере'));
  fireEvent.click(screen.getByText('Отдельные разрешения для существующих служб'));
  const select = screen.getByRole('combobox');
  const input = screen.getByLabelText('Имя контейнера или службы');
  fireEvent.change(select, {target: {value:'sirena'}});
  for (const value of ['sshd.service', 'abc;id', 'velafall-panel.service']) {
    fireEvent.change(input, {target: {value}});
    expect(screen.queryByText(/sudo velafall-agent-helper allow/)).toBeNull();
  }
  fireEvent.change(input, {target: {value:'velafall-sirena.service'}});
  expect(screen.getByText('sudo velafall-agent-helper allow sirena velafall-sirena.service')).toBeVisible();
  fireEvent.change(select, {target: {value:'privatebin'}});
  expect(input).toHaveValue('');
  fireEvent.change(input, {target: {value:'dementia-plg-privatebin'}});
  expect(screen.getByText('sudo velafall-agent-helper allow privatebin dementia-plg-privatebin')).toBeVisible();
  expect(hostsApi.enqueue).not.toHaveBeenCalled();
});

it('отличает обнаруженную службу от подтверждённого разрешения', async () => {
  vi.mocked(hostsApi.management).mockResolvedValue({ ...info, services: [{ ...service, approved: false }] });
  open();
  expect(await screen.findByText(/Агент не подтвердил разрешение/)).toBeVisible();
});
