import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Server } from '../types';
import { FeedbackProvider } from './ui/Feedback';
import { NodeDetails } from './NodeDetails';

const utilsMock = vi.hoisted(() => ({
  copyToClipboard: vi.fn(),
}));
vi.mock('../utils', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils')>()),
  copyToClipboard: utilsMock.copyToClipboard,
}));
const apiMock = vi.hoisted(() => ({
  testSsh: vi.fn(),
  rebootServer: vi.fn(),
  syncServer: vi.fn(),
  updateServerTags: vi.fn(),
}));
vi.mock('../api', () => ({
  api: apiMock,
}));

const server = (patch: Partial<Server> = {}): Server => ({
  id: 1,
  name: 'node-1',
  host: '203.0.113.10',
  ssh_port: 22,
  ssh_user: 'deploy',
  has_ssh_password: true,
  has_ssh_key: false,
  host_key: null,
  protocol: 'awg',
  awg_port: 51820,
  deployed_port: 51820,
  subnet: '10.8.0.0/24',
  server_public_key: null,
  awg_version: 3,
  latest_awg_version: 3,
  jc: 5,
  jmin: 50,
  jmax: 1000,
  s1: 1,
  s2: 2,
  s3: null,
  s4: null,
  h1: '1',
  h2: '2',
  h3: '3',
  h4: '4',
  i1: null,
  i2: null,
  i3: null,
  i4: null,
  i5: null,
  header_protection_key: null,
  extra_params: {},
  container_name: 'amnezia-awg',
  managed_by: 'demension',
  remote_panel_id: null,
  remote_panel_name: null,
  remote_panel_status: null,
  status: 'online',
  needs_sync: false,
  needs_apply: false,
  last_error: null,
  ...patch,
} as Server);

function renderDetails(
  value: Server,
  extra: Partial<{ canManageServer: boolean; canSyncServer: boolean; canEditTags: boolean }> = {},
) {
  const onServerChanged = vi.fn();
  render(
    <FeedbackProvider>
      <NodeDetails
        server={value}
        showResources={false}
        canManageServer={extra.canManageServer}
        canSyncServer={extra.canSyncServer}
        canEditTags={extra.canEditTags}
        onServerDeleted={vi.fn()}
        onEditServer={vi.fn()}
        onServerChanged={onServerChanged}
      />
    </FeedbackProvider>,
  );
  return { onServerChanged };
}

describe('NodeDetails', () => {
  beforeEach(() => {
    utilsMock.copyToClipboard.mockReset().mockResolvedValue(true);
    apiMock.testSsh.mockReset();
    apiMock.rebootServer.mockReset().mockResolvedValue({ success: true, message: 'Команда перезагрузки отправлена на ноду' });
    apiMock.syncServer.mockReset().mockResolvedValue({ success: true });
    apiMock.updateServerTags.mockReset().mockResolvedValue(server());
  });

  it('копирует SSH-команду локального сервера без пароля и ключа', async () => {
    renderDetails(server({ ssh_port: 2222 }));

    expect(screen.getByRole('button', { name: 'Перевести на агент' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Скопировать команду SSH' }));
    await waitFor(() => expect(utilsMock.copyToClipboard).toHaveBeenCalledWith('ssh -p 2222 deploy@203.0.113.10'));
    expect(await screen.findByText('Команда SSH скопирована')).toBeInTheDocument();
  });

  it('использует стандартный SSH-порт без -p', async () => {
    renderDetails(server());
    fireEvent.click(screen.getByRole('button', { name: 'Скопировать команду SSH' }));
    await waitFor(() => expect(utilsMock.copyToClipboard).toHaveBeenCalledWith('ssh deploy@203.0.113.10'));
  });

  it('не показывает копирование SSH для ноды партнёра или скрытых гостю SSH-полей', () => {
    const { unmount } = render(
      <FeedbackProvider>
        <NodeDetails
          server={server({ remote_panel_id: 2, remote_panel_name: 'partner' })}
          showResources={false}
          onServerDeleted={vi.fn()}
          onEditServer={vi.fn()}
          onServerChanged={vi.fn()}
        />
      </FeedbackProvider>,
    );
    expect(screen.queryByRole('button', { name: 'Скопировать команду SSH' })).toBeNull();
    unmount();

    renderDetails(server({ ssh_user: undefined as unknown as string, ssh_port: undefined as unknown as number }));
    expect(screen.queryByRole('button', { name: 'Скопировать команду SSH' })).toBeNull();
  });


  it('показывает оператору только разрешённую синхронизацию ноды без админских SSH-действий', async () => {
    const { onServerChanged } = renderDetails(server(), { canManageServer: false, canSyncServer: true });

    expect(screen.queryByRole('button', { name: 'Настройки сервера' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Тест SSH' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Перевести на агент' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Перезагрузить ОС' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Синхронизировать' }));

    await waitFor(() => expect(apiMock.syncServer).toHaveBeenCalledWith(1));
    expect(onServerChanged).toHaveBeenCalledTimes(1);
  });

  it('оператор редактирует теги отдельной ноды через PUT /servers/:id/tags', async () => {
    const { onServerChanged } = renderDetails(server({ tags: ['eu'] }), { canManageServer: false, canEditTags: true });

    fireEvent.click(screen.getByRole('button', { name: 'Теги (1)' }));
    fireEvent.change(screen.getByLabelText('Новый тег'), { target: { value: 'edge, EU' } });
    fireEvent.click(screen.getByRole('button', { name: 'Добавить тег' }));
    expect(screen.getByText('edge')).toBeInTheDocument();
    expect(screen.getAllByText('eu')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить теги' }));

    await waitFor(() => expect(apiMock.updateServerTags).toHaveBeenCalledWith(1, ['eu', 'edge']));
    expect(onServerChanged).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('Теги ноды сохранены')).toBeInTheDocument();
  });

  it('администратору операторские кнопки не добавляются, если их явно не включили', () => {
    renderDetails(server());
    expect(screen.queryByRole('button', { name: 'Синхронизировать' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Теги/ })).toBeNull();
  });

  it('перезагружает локальную ноду после подтверждения и скрывает кнопку у партнёра', async () => {
    const { unmount } = render(
      <FeedbackProvider>
        <NodeDetails
          server={server({ remote_panel_id: 2, remote_panel_name: 'partner' })}
          showResources={false}
          onServerDeleted={vi.fn()}
          onEditServer={vi.fn()}
          onServerChanged={vi.fn()}
        />
      </FeedbackProvider>,
    );
    expect(screen.queryByRole('button', { name: 'Перезагрузить ОС' })).toBeNull();
    unmount();

    renderDetails(server());
    fireEvent.click(screen.getByRole('button', { name: 'Перезагрузить ОС' }));
    const dialog = await screen.findByRole('dialog');
    const confirmBtn = Array.from(dialog.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Перезагрузить');
    expect(confirmBtn).toBeTruthy();
    fireEvent.click(confirmBtn!);
    await waitFor(() => expect(apiMock.rebootServer).toHaveBeenCalledWith(1));
    expect(await screen.findByText('Команда перезагрузки отправлена на ноду')).toBeInTheDocument();
  });

  it('скрывает плитку установленных сервисов при showServices={false} и убирает пустой dl без SSH', () => {
    const { unmount } = render(
      <FeedbackProvider>
        <NodeDetails
          server={server({ plugin_badges: ['Caddy', 'Сирена SIEM'] })}
          showResources={false}
          showServices={false}
          onServerDeleted={vi.fn()}
          onEditServer={vi.fn()}
          onServerChanged={vi.fn()}
        />
      </FeedbackProvider>,
    );
    expect(screen.getByText('SSH-порт')).toBeInTheDocument();
    expect(screen.queryByText('Установленные сервисы')).toBeNull();
    unmount();

    const { container } = render(
      <FeedbackProvider>
        <NodeDetails
          server={server({ has_ssh_password: false, has_ssh_key: false, ssh_port: undefined, plugin_badges: ['Caddy'] })}
          showResources={false}
          showServices={false}
          onServerDeleted={vi.fn()}
          onEditServer={vi.fn()}
          onServerChanged={vi.fn()}
        />
      </FeedbackProvider>,
    );
    expect(screen.queryByText('Установленные сервисы')).toBeNull();
    expect(container.querySelector('dl')).toBeNull();
  });
});
