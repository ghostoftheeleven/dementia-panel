import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { RustDeskStatus, Server } from '../types';
import { api } from '../api';
import { NodeRustDesk } from './NodeRustDesk';
import { FeedbackProvider } from './ui/Feedback';

vi.mock('../api', () => ({
  api: {
    getRustDeskStatus: vi.fn(),
    installRustDesk: vi.fn(),
    removeRustDesk: vi.fn(),
  },
}));

const publicKey = Buffer.alloc(32, 19).toString('base64');
const status = (patch: Partial<RustDeskStatus> = {}): RustDeskStatus => ({
  status: 'not_installed', hbbs: 'missing', hbbr: 'missing', id_server: 'node.example.com', relay_server: 'node.example.com:21117', public_key: null, ...patch,
});
const server = (patch: Partial<Server> = {}) => ({
  id: 1,
  host: 'node.example.com',
  remote_panel_id: null,
  rustdesk_public_key: null,
  ...patch,
}) as Server;

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.getRustDeskStatus).mockResolvedValue(status());
  vi.mocked(api.installRustDesk).mockResolvedValue(status({ status: 'running', hbbs: 'running', hbbr: 'running', public_key: publicKey }));
  vi.mocked(api.removeRustDesk).mockResolvedValue();
});

function setup(props: { readOnly?: boolean; node?: Server } = {}) {
  const onChanged = vi.fn();
  render(<FeedbackProvider><NodeRustDesk server={props.node ?? server()} readOnly={props.readOnly} onChanged={onChanged} /></FeedbackProvider>);
  return { onChanged };
}

describe('карточка RustDesk Server', () => {
  it('показывает статус и копирует ID/Relay/публичный ключ', async () => {
    vi.mocked(api.getRustDeskStatus).mockResolvedValue(status({ status: 'running', hbbs: 'running', hbbr: 'running', public_key: publicKey }));
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    setup();

    expect(await screen.findByText('Работает')).toBeInTheDocument();
    expect(screen.getByText('node.example.com:21117')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Скопировать Публичный ключ' }));

    await waitFor(() => expect(writeText).toHaveBeenCalledWith(publicKey));
  });

  it('не повторяет SSH-проверку при перерисовке с новым callback экрана', () => {
    const node = server();
    const onChanged = vi.fn();
    const view = render(<FeedbackProvider><NodeRustDesk server={node} onChanged={onChanged} /></FeedbackProvider>);

    view.rerender(<FeedbackProvider><NodeRustDesk server={node} onChanged={vi.fn()} /></FeedbackProvider>);

    expect(api.getRustDeskStatus).toHaveBeenCalledTimes(1);
  });

  it('устанавливает RustDesk и уведомляет экран серверов об изменении ключа', async () => {
    const { onChanged } = setup();

    fireEvent.click(await screen.findByRole('button', { name: 'Установить RustDesk' }));

    await waitFor(() => expect(api.installRustDesk).toHaveBeenCalledWith(1));
    expect(await screen.findByText(publicKey)).toBeInTheDocument();
    expect(onChanged).toHaveBeenCalledOnce();
  });

  it('удаляет сервер только после подтверждения', async () => {
    vi.mocked(api.getRustDeskStatus).mockResolvedValue(status({ status: 'running', hbbs: 'running', hbbr: 'running', public_key: publicKey }));
    const { onChanged } = setup();
    fireEvent.click(await screen.findByRole('button', { name: 'Удалить' }));

    expect(await screen.findByRole('dialog')).toHaveTextContent('Клиенты больше не смогут подключаться');
    expect(api.removeRustDesk).not.toHaveBeenCalled();
    fireEvent.click(screen.getAllByRole('button', { name: 'Удалить' }).at(-1)!);

    await waitFor(() => expect(api.removeRustDesk).toHaveBeenCalledWith(1));
    expect(onChanged).toHaveBeenCalledTimes(2);
    expect(await screen.findByText('Не установлен')).toBeInTheDocument();
  });

  it('показывает сохранённый публичный ключ в режиме только для чтения без SSH-запросов', () => {
    setup({ readOnly: true, node: server({ rustdesk_public_key: publicKey }) });

    expect(screen.getByText(publicKey)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Установить RustDesk' })).not.toBeInTheDocument();
    expect(api.getRustDeskStatus).not.toHaveBeenCalled();
  });

  it('предупреждает о несовпадении адреса relay-сервера после смены хоста ноды', async () => {
    vi.mocked(api.getRustDeskStatus).mockResolvedValue(status({
      status: 'running',
      hbbs: 'running',
      hbbr: 'running',
      id_server: 'new.example.com',
      relay_server: 'new.example.com:21117',
      public_key: publicKey,
      relay_mismatch: true,
      configured_relay_server: 'old.example.com:21117',
    }));
    setup({ node: server({ host: 'new.example.com' }) });

    expect(await screen.findByText(/Адрес ноды изменился/)).toHaveTextContent('old.example.com:21117');
  });

  it('показывает статус проверки и сбрасывает прежнюю ошибку при смене адреса ноды', async () => {
    let finishSecond!: (value: RustDeskStatus) => void;
    vi.mocked(api.getRustDeskStatus)
      .mockRejectedValueOnce(new Error('SSH timeout'))
      .mockImplementationOnce(() => new Promise((resolve) => { finishSecond = resolve; }));
    const onChanged = vi.fn();
    const view = render(<FeedbackProvider><NodeRustDesk server={server({ host: 'old.example.com' })} onChanged={onChanged} /></FeedbackProvider>);

    expect(await screen.findByRole('alert')).toHaveTextContent('SSH timeout');

    view.rerender(<FeedbackProvider><NodeRustDesk server={server({ host: 'new.example.com' })} onChanged={onChanged} /></FeedbackProvider>);

    expect(screen.queryByText('SSH timeout')).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Проверка RustDesk по SSH…');

    finishSecond(status({ id_server: 'new.example.com', relay_server: 'new.example.com:21117' }));
    expect(await screen.findByText('new.example.com:21117')).toBeInTheDocument();
  });
});
