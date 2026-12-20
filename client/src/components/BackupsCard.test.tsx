import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { BackupSettings, RemoteBackup } from '../types';
import { FeedbackProvider } from './ui/Feedback';
import { BackupsCard } from './BackupsCard';

const api = vi.hoisted(() => ({
  getBackupSettings: vi.fn(),
  updateBackupSettings: vi.fn(),
  getBackups: vi.fn(),
  runBackup: vi.fn(),
  verifyBackup: vi.fn(),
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
  it('сохраняет причину сбоя проверки при ошибке обновления статуса', async () => {
    setup();
    await screen.findByText(backupFile.name);
    api.verifyBackup.mockRejectedValueOnce(new Error('Архив повреждён'));
    api.getBackupSettings.mockRejectedValueOnce(new Error('Нет связи'));
    fireEvent.click(screen.getByRole('button', { name: 'Проверить копию' }));
    expect(await screen.findByText(/Нет связи/)).toHaveTextContent('Архив повреждён');
  });

  it('предупреждает о смене назначения после успешной проверки', async () => {
    setup();
    await screen.findByText(backupFile.name);
    api.verifyBackup.mockResolvedValueOnce({ success: true, db_version: 48 });
    api.getBackupSettings.mockResolvedValueOnce({ ...settings, revision: 'new' });
    fireEvent.click(screen.getByRole('button', { name: 'Проверить копию' }));
    const message = await screen.findByText(/Хранилище изменилось/);
    expect(message).toHaveTextContent('Копия проверена');
    expect(message).toHaveClass('text-warn');
  });

  it('сохраняет отдельный лимит и проверяет зеркало без потери правок формы', async () => {
    api.updateBackupSettings.mockImplementationOnce(async data => data);
    setup();
    fireEvent.click(await screen.findByLabelText('Дублировать архивы в Google Drive'));
    expect(screen.getByText(/без ограничения/)).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText(/Проверять зеркало/));
    fireEvent.change(screen.getByLabelText('Хранить копий на зеркале'), { target: { value: '4' } });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
    await screen.findByText('Настройки резервных копий сохранены');
    expect(api.updateBackupSettings).toHaveBeenCalledWith(expect.objectContaining({ mirror: true, mirror_verify: true, mirror_retention: 4 }));
    fireEvent.change(screen.getByLabelText('Период, часов'), { target: { value: '8' } });
    api.verifyBackup.mockRejectedValueOnce(new Error('Ошибка проверки'));
    api.getBackupSettings.mockResolvedValueOnce({ ...settings, mirror: true, mirror_status: { last_verify_error: 'Сбой зеркала' } });
    fireEvent.click(screen.getByRole('button', { name: 'Проверить копию на зеркале' }));
    expect(await screen.findByText(/Сбой зеркала/)).toBeInTheDocument();
    expect(api.verifyBackup).toHaveBeenCalledWith(true, settings.revision);
    expect(screen.getByLabelText('Период, часов')).toHaveValue(8);
  });

  it('показывает историю по облакам и не отправляет её при сохранении', async () => {
    const row = { at: '2026-12-16T10:00:00Z', duration_ms: 1250, file: 'check.dpm' };
    api.getBackupSettings.mockResolvedValueOnce({ ...settings, checks: {
      google: [{ ...row, result: 'integrity' }], yandex: [{ ...row, result: 'success' }],
    } });
    setup();
    fireEvent.click(await screen.findByText('История проверок и пробных восстановлений'));
    expect(screen.getByText('Пробное восстановление прошло успешно')).toBeVisible();
    expect(screen.getByText('Ошибка проверки целостности')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
    await screen.findByText('Настройки резервных копий сохранены');
    expect(api.updateBackupSettings.mock.calls[0][0]).not.toHaveProperty('checks');
  });

  it('позволяет выбрать диск зеркалом и меняет назначения местами без дублирования', async () => {
    setup();
    fireEvent.click(await screen.findByLabelText('Дублировать архивы в Google Drive'));
    fireEvent.change(screen.getByLabelText('Хранилище зеркала'), { target: { value: 'local' } });
    expect(screen.getByText(/VELAFALL_BACKUP_DIR/)).toBeVisible();
    fireEvent.change(screen.getByLabelText('Хранилище'), { target: { value: 'local' } });
    expect(screen.getByLabelText('Хранилище зеркала')).toHaveValue('yandex');
  });

  it('при ошибке обновления сохраняет список и показывает причину', async () => {
    setup();
    await screen.findByText(backupFile.name);
    api.getBackups.mockRejectedValueOnce(new Error('Нет связи'));
    fireEvent.click(screen.getByRole('button', { name: 'Обновить' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Нет связи');
    expect(screen.getByText(backupFile.name)).toBeInTheDocument();
  });

  it('показывает неполную ротацию и не разрешает удалять старый архив', async () => {
    api.runBackup.mockResolvedValueOnce({ success: true, error: 'Архив загружен, ротация не выполнена' });
    api.getBackups.mockResolvedValue({ backups: [{ ...backupFile, legacy: true }] });
    setup();
    await screen.findByText(backupFile.name);
    expect(screen.queryByLabelText(`Удалить копию ${backupFile.name}`)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Создать сейчас' }));
    expect(await screen.findByText(/ротация не выполнена/)).toHaveClass('text-warn');
    await waitFor(() => expect(api.getBackupSettings).toHaveBeenCalledTimes(2));
  });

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

it.each([
  ['google', 'ID папки Google'],
  ['google', 'Client ID Google OAuth'],
  ['google', 'Токен обновления OAuth'],
  ['google', 'Секрет клиента OAuth'],
  ['yandex', 'Логин Яндекс Диска'],
  ['yandex', 'Пароль приложения'],
])('блокирует действия до сохранения или отмены правок %s — %s', async (provider, label) => {
  api.getBackupSettings.mockResolvedValueOnce({ ...settings, provider });
  setup();
  const field = await screen.findByLabelText<HTMLInputElement>(label);
  const old = field.value;
  fireEvent.change(field, { target: { value: 'new' } });
  for (const name of ['Создать сейчас', 'Проверить копию', 'Проверить подключение']) {
    expect(screen.getByRole('button', { name })).toBeDisabled();
  }
  fireEvent.change(field, { target: { value: old } });
  expect(screen.getByRole('button', { name: 'Создать сейчас' })).toBeEnabled();
});
