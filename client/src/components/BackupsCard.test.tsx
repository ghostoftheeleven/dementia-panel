import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { BackupSettings, RemoteBackup } from '../types';
import { FeedbackProvider } from './ui/Feedback';
import { BackupsCard } from './BackupsCard';

const api = vi.hoisted(() => ({
  getBackupSettings: vi.fn(),
  updateBackupSettings: vi.fn(),
  getBackups: vi.fn(),
  deleteBackup: vi.fn(),
  downloadBackup: vi.fn(),
}));
vi.mock('../api', () => ({ api }));

const settings: BackupSettings = {
  enabled: true,
  provider: 'yandex',
  interval_hours: 24,
  retention: 7,
  yandex_username: 'user',
  yandex_password_saved: true,
  google_client_id: '',
  google_client_secret_saved: false,
  google_refresh_token_saved: false,
  google_folder_id: '',
  last_run: null,
  last_error: null,
};

const backupFile: RemoteBackup = { id: 'f-1', name: 'backup-2026-01-01.dpb', created_at: '2026-01-01', size: 1024 };

function setup() {
  render(
    <FeedbackProvider>
      <BackupsCard />
    </FeedbackProvider>
  );
}

beforeEach(() => {
  api.getBackupSettings.mockReset().mockResolvedValue(settings);
  api.updateBackupSettings.mockReset().mockResolvedValue(settings);
  api.getBackups.mockReset().mockResolvedValue({ backups: [backupFile] });
  api.deleteBackup.mockReset().mockResolvedValue(undefined);
});

describe('BackupsCard', () => {
  it('после сохранения настроек хранилища заново загружает список удалённых копий', async () => {
    const calls: string[] = [];
    api.getBackups.mockImplementation(async () => {
      calls.push('files');
      return { backups: [backupFile] };
    });
    api.updateBackupSettings.mockImplementation(async () => {
      calls.push('save');
      return settings;
    });
    setup();
    await screen.findByText('backup-2026-01-01.dpb');

    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));

    await waitFor(() => expect(screen.getByText('Настройки резервных копий сохранены')).toBeInTheDocument());
    expect(calls).toEqual(['files', 'save', 'files']);
  });

  it('удаление копии требует подтверждения и не выполняется без него', async () => {
    setup();
    fireEvent.click(await screen.findByLabelText('Удалить копию backup-2026-01-01.dpb'));

    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('Удалить резервную копию');
    expect(api.deleteBackup).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Отмена' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.deleteBackup).not.toHaveBeenCalled();
    expect(screen.getByText('backup-2026-01-01.dpb')).toBeInTheDocument();
  });

  it('после подтверждения удаляет копию и обновляет список', async () => {
    setup();
    fireEvent.click(await screen.findByLabelText('Удалить копию backup-2026-01-01.dpb'));

    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Удалить' }));

    await waitFor(() => expect(api.deleteBackup).toHaveBeenCalledWith('f-1'));
    // Список перечитывается после удаления: первый раз при открытии карточки, второй — после удаления
    await waitFor(() => expect(api.getBackups).toHaveBeenCalledTimes(2));
  });
});
