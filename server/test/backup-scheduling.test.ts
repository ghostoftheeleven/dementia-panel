import { PluginRuntime } from '../src/services/plugin-runtime.service.js';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { getSetting, initDatabase, setSetting } from '../src/db/index.js';
import { BackupService } from '../src/services/backup.service.js';
import { createAdminApi } from './helpers/api.js';
import { startTestServer, TestEnv } from './test-app.js';

let env: TestEnv;
let admin: ReturnType<typeof createAdminApi>;
beforeAll(async () => {
  initDatabase();
  env = await startTestServer();
  admin = createAdminApi(env, 'backupadmin');
});
afterAll(() => env.close());

afterEach(() => {
  vi.restoreAllMocks();
  for (const key of [
    'backup_last_run', 'backup_retention', 'backup_interval_hours',
    'backup_enabled', 'backup_provider', 'backup_last_error',
    'backup_yandex_verify_retry_at', 'backup_retry_count', 'backup_next_retry_at',
  ]) setSetting(key, null);
});

it('ошибка в конце формы сохраняет прежние настройки', async () => {
  setSetting('backup_retention', '10');
  const res = await admin.api('/api/backups/settings', 'PUT', {
    enabled: true, provider: 'google', interval_hours: 24, retention: 1, google_folder_id: 42,
  });
  expect(res.status).toBe(400);
  expect(getSetting('backup_retention')).toBe('10');
});

it('повторная проверка после сбоя откладывается', async () => {
  setSetting('backup_enabled', '1');
  setSetting('backup_last_run', new Date().toISOString());
  vi.spyOn(BackupService, 'verifyLatest').mockResolvedValue({ success: false, error: 'ошибка' });
  expect(await BackupService.verifyIfDue()).toBe(true);
  expect(await BackupService.verifyIfDue()).toBe(false);
});

it('проверка исключает создание новой копии', async () => {
  const start = vi.spyOn(PluginRuntime, 'runBackupHooks').mockRejectedValue(new Error('контрольная остановка'));
  vi.spyOn(BackupService as any, 'getStorage').mockReturnValue({ list: async () => [] });
  const verification = BackupService.verifyLatest();
  await BackupService.runNow();
  await verification;
  expect(start).not.toHaveBeenCalled();
});

it('не меняет основное облако во время пробного восстановления', async () => {
  const pending = Promise.withResolvers<never[]>();
  vi.spyOn(BackupService as any, 'getStorage').mockReturnValue({ list: () => pending.promise });
  const verification = BackupService.verifyLatest();
  try {
    const res = await admin.api('/api/backups/settings', 'PUT', {
      enabled: true, provider: 'google', interval_hours: 24, retention: 1,
    });
    expect(res.status).toBe(409);
    expect(BackupService.getSettings().provider).toBe('yandex');
  } finally {
    pending.resolve([]);
    await verification;
  }
});
