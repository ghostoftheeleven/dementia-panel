import { useServerInventory } from '../hooks/useServerInventory';
// @vitest-environment-options {"url":"https://panel.example/"}
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { hostsApi } from '../api/hosts';
import { ServerAgent, InviteAgent } from './HostMonitor';
import { FeedbackProvider } from './ui/Feedback';

vi.mock('../api/hosts', () => ({ hostsApi: { list: vi.fn(), enableWindowsSirena: vi.fn(), sshUpgrade: vi.fn(), update: vi.fn(), helper: vi.fn(), invite: vi.fn(), revoke: vi.fn(), setInterval: vi.fn(), link: vi.fn() } }));

function Cards({ servers }: { servers: Parameters<typeof useServerInventory>[0] }) {
  const inventory = useServerInventory(servers, true);
  return <>
    <button onClick={inventory.refresh}>Обновить мониторинг</button>
    {inventory.entries.map(host => <ServerAgent key={host.id} {...inventory} host={host} expanded />)}
  </>;
}

const local = { id: 0, name: 'Сервер панели', hostname: 'alpha', kind: 'local' as const, lastSeen: new Date().toISOString(), online: true, metrics: null };
const agent = { ...local, id: 8, kind: 'agent' as const, name: 'beta', online: false, serverIds: [] as number[], intervalSeconds: 20, desiredRevision: 1, appliedRevision: 1 };
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(hostsApi.list).mockResolvedValue([local]);
});

it('показывает локальный сервер, приглашение и одноразовый токен только до закрытия окна', async () => {
  vi.mocked(hostsApi.invite).mockResolvedValue({ command: 'installer.sh', token: 'secret', expiresAt: new Date(Date.now() + 900000).toISOString() });
  render(<Cards servers={[]} />);
  expect(await screen.findByText('Сервер панели')).toBeVisible();
  expect(screen.queryByText('Отозвать доступ')).toBeNull();
  const invitation = render(<InviteAgent onClose={() => invitation.unmount()} />);
  fireEvent.change(screen.getByLabelText('Название сервера'), { target: { value: 'beta' } });
  fireEvent.click(screen.getByText('Получить скрипт установки'));
  expect(await screen.findByText('installer.sh')).toBeVisible();
  expect(hostsApi.invite).toHaveBeenCalledWith('beta', 'https://panel.example', 'linux', true);
  expect(screen.getByText('secret')).toBeVisible();
  fireEvent.click(screen.getByText('Готово'));
  expect(screen.queryByText('secret')).toBeNull();
});

it('отзывает доступ только после подтверждения и обновляет список', async () => {
  vi.mocked(hostsApi.list).mockResolvedValueOnce([local, agent]);
  vi.mocked(hostsApi.revoke).mockResolvedValue({ success: true });
  render(<FeedbackProvider><Cards servers={[]} /></FeedbackProvider>);
  expect(await screen.findByText('Нет связи')).toBeVisible();
  fireEvent.click(screen.getByText('Отозвать доступ'));
  expect(hostsApi.revoke).not.toHaveBeenCalled();
  fireEvent.click(within(screen.getByRole('dialog')).getByText('Отозвать доступ'));
  await waitFor(() => expect(hostsApi.revoke).toHaveBeenCalledWith(8));
  await waitFor(() => expect(screen.queryByText('beta')).toBeNull());
});

it('показывает изменение интервала до подтверждения агента', async () => {
  vi.mocked(hostsApi.list).mockResolvedValueOnce([local, agent])
    .mockResolvedValueOnce([local, { ...agent, intervalSeconds: 60, desiredRevision: 2 }]);
  vi.mocked(hostsApi.setInterval).mockResolvedValue({ success: true });
  render(<Cards servers={[]} />);
  const field = await screen.findByRole('combobox');
  expect(field).toHaveValue('20');
  fireEvent.change(field, { target: { value: '60' } });
  expect(await screen.findByText('Ждём подтверждения агента')).toBeVisible();
  expect(hostsApi.setInterval).toHaveBeenCalledWith(8, 60);
  expect(field).toHaveValue('60');
});

it('привязывает несколько SSH-записей только по выбору и исключает партнёрские серверы', async () => {
  const servers = [
    { id: 1, name: 'AWG', host: 'beta', remote_panel_id: null },
    { id: 2, name: 'VLESS', host: 'beta', remote_panel_id: null },
    { id: 3, name: 'Partner', host: 'elsewhere', remote_panel_id: 1 },
  ];
  vi.mocked(hostsApi.list).mockResolvedValueOnce([{ ...agent, serverIds: [1] }])
    .mockResolvedValueOnce([{ ...agent, serverIds: [1, 2] }])
    .mockResolvedValueOnce([{ ...agent, serverIds: [2] }]);
  vi.mocked(hostsApi.link).mockResolvedValue({ success: true });
  render(<Cards servers={servers} />);
  const field = await screen.findByLabelText('SSH-сервер · beta');
  expect(screen.queryByText(/Partner/)).toBeNull();
  expect(screen.getByText('AWG')).toBeVisible();
  fireEvent.change(field, { target: { value: '2' } });
  expect(hostsApi.link).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Привязать'));
  expect(await screen.findByText('VLESS')).toBeVisible();
  expect(hostsApi.link).toHaveBeenCalledWith(8, 2, true);
  expect(screen.queryByLabelText('SSH-сервер · beta')).toBeNull();
  fireEvent.click(screen.getByLabelText('Отвязать · AWG'));
  expect(await screen.findByLabelText('SSH-сервер · beta')).toBeVisible();
  expect(hostsApi.link).toHaveBeenCalledWith(8, 1, false);
});

it('показывает PowerShell и режим мониторинга для Windows без команд Linux', async () => {
  vi.mocked(hostsApi.list).mockResolvedValue([{ ...agent, metrics: { platform: 'windows', arch: 'amd64', version: '1.2.0',
    memoryAvailableBytes: 1, memoryTotalBytes: 2, diskFreeBytes: 1, diskTotalBytes: 2, load1: null, uptimeSeconds: 100 } }]);
  vi.mocked(hostsApi.invite).mockResolvedValue({ command: 'install.ps1', token: 'secret', expiresAt: new Date(Date.now() + 900000).toISOString() });
  render(<Cards servers={[]} />);
  expect(await screen.findByText('Агент Windows')).toBeVisible();
  expect(screen.queryByText(/Плагины и задания/)).toBeNull();
  render(<InviteAgent onClose={vi.fn()} />);
  fireEvent.change(screen.getByLabelText('Операционная система'), { target: { value: 'windows' } });
  fireEvent.change(screen.getByLabelText('Название сервера'), { target: { value: 'win' } });
  fireEvent.click(screen.getByText('Получить скрипт установки'));
  expect(await screen.findByText(/Выполните команду в PowerShell/)).toBeVisible();
  expect(hostsApi.invite).toHaveBeenCalledWith('win', 'https://panel.example', 'windows', true);
});

it('показывает сборку и запрашивает обновление агента только после подтверждения', async () => {
  const update = {release:'v0.3.47',latest:'v0.3.48',state:'idle' as const,available:true};
  vi.mocked(hostsApi.list).mockResolvedValueOnce([{...agent,online:true,update}])
    .mockResolvedValueOnce([{...agent,online:true,update:{...update,state:'queued',requested:update.latest}}]);
  vi.mocked(hostsApi.update).mockResolvedValue({id:'job',state:'queued'});
  render(<FeedbackProvider><Cards servers={[]} /></FeedbackProvider>);
  fireEvent.click(await screen.findByText('Обновить агент до v0.3.48'));
  expect(hostsApi.update).not.toHaveBeenCalled();
  fireEvent.click(within(await screen.findByRole('dialog')).getByText('Обновить агент'));
  expect(await screen.findByText(/Ждём связи с агентом/)).toBeVisible();
  expect(hostsApi.update).toHaveBeenCalledWith(8);
  expect(hostsApi.helper).not.toHaveBeenCalled();
});

const legacy = { ...agent, online: true, serverIds: [1, 2, 3], metrics: {
  platform: 'linux' as const, arch: 'amd64', version: '1.4.0', memoryAvailableBytes: 1,
  memoryTotalBytes: 2, diskFreeBytes: 1, diskTotalBytes: 2, load1: 0, uptimeSeconds: 100,
} };
const sshUpgrade = { state: 'idle' as const, serverIds: [1, 2], message: '' };

it('обновляет через выбранный доступ SSH после подтверждения и показывает ход операции', async () => {
  const running = { state: 'running' as const, message: 'Ожидание нового агента' };
  vi.mocked(hostsApi.list).mockResolvedValueOnce([{ ...legacy, sshUpgrade }])
    .mockResolvedValue([{ ...legacy, sshUpgrade: { ...sshUpgrade, ...running } }]);
  vi.mocked(hostsApi.sshUpgrade).mockResolvedValue(running);
  const servers = [1, 2, 3].map(id => ({ id, name: 'Узел ' + id, host: 'beta', remote_panel_id: null }));
  render(<FeedbackProvider><Cards servers={servers} /></FeedbackProvider>);
  const button = await screen.findByText('Обновить агент по SSH');
  expect(button).toBeDisabled();
  const select = screen.getByLabelText('Сохранённый доступ SSH');
  expect(within(select).queryByText(/Узел 3/)).toBeNull();
  fireEvent.change(select, { target: { value: '2' } });
  fireEvent.change(screen.getByLabelText('Адрес панели при регистрации'), { target: { value: 'https://other.example' } });
  fireEvent.click(button);
  expect(hostsApi.sshUpgrade).not.toHaveBeenCalled();
  const dialog = within(await screen.findByRole('dialog'));
  expect(dialog.getByText(/Узел 2/)).toBeVisible();
  fireEvent.click(dialog.getByText('Обновить по SSH'));
  await waitFor(() => expect(hostsApi.sshUpgrade).toHaveBeenCalledWith(8, 2, 'https://other.example'));
  await waitFor(() => expect(screen.getByText('Отозвать доступ')).toBeDisabled());
  expect(screen.getByText('Ожидание нового агента')).toBeVisible();
  expect(screen.queryByText('Обновить агент по SSH')).toBeNull();
  expect(hostsApi.helper).not.toHaveBeenCalled();
  expect(hostsApi.update).not.toHaveBeenCalled();
});

it('не отправляет обновление по SSH без связи, сохраняет вариант вручную при отсутствии SSH', async () => {
  const win = { ...legacy, metrics: { ...legacy.metrics, platform: 'windows' as const, load1: null } };
  vi.mocked(hostsApi.list).mockResolvedValueOnce([{ ...win, sshUpgrade: { ...sshUpgrade, serverIds: [1] }, online: false }])
    .mockResolvedValue([win]);
  render(<Cards servers={[]} />);
  expect(await screen.findByText('Обновить агент по SSH')).toBeDisabled();
  expect(screen.getByText(/правами администратора Windows/)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Обновить мониторинг' }));
  expect(await screen.findByText('Подключить обновления из панели')).toBeVisible();
  expect(screen.queryByText('Обновить агент по SSH')).toBeNull();
  expect(hostsApi.sshUpgrade).not.toHaveBeenCalled();
});

it('показывает обновление по SSH для прежнего агента 1.5.1 с sshUpgrade', async () => {
  const old = { ...legacy, metrics: { ...legacy.metrics, version: '1.5.1' }, sshUpgrade: { ...sshUpgrade, serverIds: [1] } };
  vi.mocked(hostsApi.list).mockResolvedValue([old]);
  render(<Cards servers={[{ id: 1, name: 'Узел 1', host: 'beta', remote_panel_id: null }]} />);
  expect(await screen.findByText('Обновить агент по SSH')).toBeEnabled();
});

it('включает Сирену на Windows по ID хоста без создания ноды',async()=>{
  vi.mocked(hostsApi.list).mockResolvedValue([{...agent,online:true,sirenaAvailable:true,sirenaEnabled:false,
    metrics:{platform:'windows',arch:'amd64',version:'1.5.0',load1:null,memoryTotalBytes:8,memoryAvailableBytes:2,
      diskTotalBytes:10,diskFreeBytes:5,uptimeSeconds:3}}]);
  render(<FeedbackProvider><Cards servers={[]} /></FeedbackProvider>);
  fireEvent.click(await screen.findByText('Включить'));
  fireEvent.click(within(await screen.findByRole('dialog')).getByText('Включить'));
  await waitFor(()=>expect(hostsApi.enableWindowsSirena).toHaveBeenCalledWith(8));
});

it('скрывает дублирующиеся метрики железа и имя сервера в привязанном ServerAgent, но оставляет их для отдельного хоста', () => {
  const hostWithMetrics = {
    ...agent,
    online: true,
    metrics: {
      platform: 'linux' as const,
      arch: 'amd64',
      version: '1.6.0',
      load1: 1.25,
      memoryTotalBytes: 1024 * 1024 * 1024,
      memoryAvailableBytes: 512 * 1024 * 1024,
      diskTotalBytes: 10 * 1024 * 1024 * 1024,
      diskFreeBytes: 4 * 1024 * 1024 * 1024,
      uptimeSeconds: 7200,
    },
  };
  const baseProps = { refresh: vi.fn(), available: [], names: new Map<number, string>() };

  const { unmount } = render(
    <FeedbackProvider>
      <ServerAgent {...baseProps} host={hostWithMetrics} linked serverName="beta" />
    </FeedbackProvider>,
  );
  expect(screen.getByText('Агент · На связи')).toBeVisible();
  expect(screen.getByText('alpha · amd64 · 1.6.0')).toBeVisible();
  expect(screen.queryByText(/beta ·/)).toBeNull();
  expect(screen.getByRole('button', { name: /Управление агентом/ })).toBeVisible();
  for (const label of ['Нагрузка за 1 мин', 'Доступно ОЗУ', 'Свободно на диске', 'Время работы', 'Метрик пока нет']) {
    expect(screen.queryByText(label)).toBeNull();
  }
  unmount();

  const { unmount: unmountEmpty } = render(
    <FeedbackProvider>
      <ServerAgent {...baseProps} host={agent} linked serverName="other" />
    </FeedbackProvider>,
  );
  expect(screen.getByText('beta · alpha')).toBeVisible();
  expect(screen.queryByText('Метрик пока нет')).toBeNull();
  unmountEmpty();

  render(
    <FeedbackProvider>
      <ServerAgent {...baseProps} host={hostWithMetrics} />
    </FeedbackProvider>,
  );
  expect(screen.getByText('Нагрузка за 1 мин')).toBeVisible();
  expect(screen.getByText('Доступно ОЗУ')).toBeVisible();
  expect(screen.getByText('Свободно на диске')).toBeVisible();
  expect(screen.getByText('Время работы')).toBeVisible();
});
