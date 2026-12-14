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

function renderDetails(value: Server) {
  render(
    <FeedbackProvider>
      <NodeDetails
        server={value}
        showResources={false}
        onServerDeleted={vi.fn()}
        onEditServer={vi.fn()}
        onServerChanged={vi.fn()}
      />
    </FeedbackProvider>,
  );
}

describe('NodeDetails', () => {
  beforeEach(() => {
    utilsMock.copyToClipboard.mockReset().mockResolvedValue(true);
    apiMock.testSsh.mockReset();
    apiMock.rebootServer.mockReset().mockResolvedValue({ success: true, message: 'Команда перезагрузки отправлена на ноду' });
  });

  it('копирует SSH-команду локального сервера без пароля и ключа', async () => {
    renderDetails(server({ ssh_port: 2222 }));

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
    expect(screen.queryByRole('button', { name: 'Перезагрузить' })).toBeNull();
    unmount();

    renderDetails(server());
    fireEvent.click(screen.getByRole('button', { name: 'Перезагрузить' }));
    const dialog = await screen.findByRole('dialog');
    const confirmBtn = Array.from(dialog.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Перезагрузить');
    expect(confirmBtn).toBeTruthy();
    fireEvent.click(confirmBtn!);
    await waitFor(() => expect(apiMock.rebootServer).toHaveBeenCalledWith(1));
    expect(await screen.findByText('Команда перезагрузки отправлена на ноду')).toBeInTheDocument();
  });
});
