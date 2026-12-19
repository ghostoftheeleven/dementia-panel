import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { getSetting, initDatabase, setSetting } from '../src/db/index.js';
import { isEncrypted } from '../src/services/secrets.service.js';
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
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  for (const key of ['backup_enabled', 'backup_provider', 'backup_yandex_username', 'backup_yandex_password', 'backup_google_client_id', 'backup_google_client_secret', 'backup_google_refresh_token', 'backup_recovery_key']) setSetting(key, null);
});

describe('API резервных копий', () => {
  it('шифрует облачные секреты и не возвращает их', async () => {
    const response = await admin.api('/api/backups/settings', 'PUT', {
      enabled: true, provider: 'yandex', interval_hours: 24, retention: 10,
      yandex_username: 'user', yandex_password: 'app-secret',
    });
    expect(response.status).toBe(200);
    expect(response.body.settings).toMatchObject({ enabled: true, provider: 'yandex', yandex_password_saved: true });
    expect(JSON.stringify(response.body)).not.toContain('app-secret');
    expect(isEncrypted(getSetting('backup_yandex_password'))).toBe(true);
  });

  it('показывает ключ восстановления только после правильного пароля', async () => {
    expect((await admin.api('/api/backups/recovery-key', 'POST', { password: 'wrong' })).status).toBe(400);
    const response = await admin.api('/api/backups/recovery-key', 'POST', { password: 'TestPassword123!' });
    expect(response.status).toBe(200);
    expect(Buffer.from(response.body.recovery_key, 'base64')).toHaveLength(32);
    expect(isEncrypted(getSetting('backup_recovery_key'))).toBe(true);
  });


  const save = (provider: string, google_folder_id = '') => admin.api('/api/backups/settings', 'PUT', {
    enabled: true, provider, interval_hours: 24, retention: 10, google_folder_id,
  });

  function storageFixture() {
    const owner = 'a'.repeat(32);
    setSetting('backup_instance_id', owner);
    const storage = {
      list: vi.fn().mockResolvedValue([
        { id: 'owned.dpm', name: `dementia-${owner}-2026-01-01T00-00-00Z.dpm` },
        { id: 'legacy', name: 'dementia-2026-01-01T00-00-00Z.dpm' },
      ]),
      delete: vi.fn(),
      download: vi.fn().mockResolvedValue(Buffer.from('test')),
    };
    vi.spyOn(BackupService as any, 'getStorage').mockReturnValue(storage);
    return storage;
  }

  it('проверяет принадлежность и передаёт исходный ID адаптеру', async () => {
    const storage = storageFixture();
    const [owned, legacy] = (await admin.api('/api/backups')).body.backups;
    expect((await admin.api('/api/backups/' + owned.id + 'missing', 'DELETE')).status).toBe(404);
    expect((await admin.api('/api/backups/' + legacy.id, 'DELETE')).status).toBe(404);
    expect(storage.delete).not.toHaveBeenCalled();
    expect((await admin.api('/api/backups/' + owned.id, 'DELETE')).status).toBe(200);
    expect(storage.delete).toHaveBeenCalledWith('owned.dpm');
  });

  it.each(['DELETE', 'GET'])('отклоняет %s при смене назначения до или во время запроса', async method => {
    await save('local');
    const storage = storageFixture();
    const file = (await admin.api('/api/backups')).body.backups[0];
    const path = '/api/backups/' + file.id + (method === 'GET' ? '/download' : '');
    storage.list.mockImplementationOnce(async () => {
      expect((await save('s3')).status).toBe(200);
      return storage.list();
    });
    expect((await admin.api(path, method)).status).toBe(409);
    expect((await admin.api(path, method)).status).toBe(409);
    expect(storage.delete).not.toHaveBeenCalled();
    expect(storage.download).not.toHaveBeenCalled();
  });

  it('смена папки обновляет расписание и сохраняет защиту проверенного файла', async () => {
    await save('google', 'A');
    const now = new Date().toISOString();
    setSetting('backup_last_run', now);
    setSetting('backup_google_last_verified_at', now);
    setSetting('backup_google_last_verified_file', 'A.dpm');
    expect((await save('google', 'A')).body.settings.last_run).toBe(now);
    expect((await save('google', 'B')).body.settings).toMatchObject({
      last_run: null, last_verified_at: null, last_verified_file: null,
    });
    expect(getSetting('backup_google_protected_file')).toBe('A.dpm');
  });

  it('при смене бакета сбрасывает статус и расписание', async () => {
    await save('s3');
    vi.stubEnv('DEMENTIA_S3_BUCKET', 'first');
    BackupService.syncEnvironment();
    setSetting('backup_last_run', new Date().toISOString());
    setSetting('backup_s3_last_verified_file', 'first.dpm');
    vi.stubEnv('DEMENTIA_S3_BUCKET', 'second');
    BackupService.syncEnvironment();
    expect(BackupService.getSettings()).toMatchObject({ last_run: null, last_verified_file: null });
  });

  it('возвращает список удалённых копий и запускает создание', async () => {
    vi.spyOn(BackupService, 'list').mockResolvedValue([{ id: 'one', name: 'one.dpm', created_at: '2026-01-01T00:00:00Z', size: 10 }]);
    const list = await admin.api('/api/backups');
    expect(list.body.backups[0].name).toBe('one.dpm');
    vi.spyOn(BackupService, 'runNow').mockResolvedValue({ success: true });
    expect((await admin.api('/api/backups/run', 'POST')).body.success).toBe(true);
  });
});

it('устаревшая вкладка не получает список и не запускает копирование в новое хранилище', async () => {
  const { revision, provider } = (await admin.api('/api/backups/settings')).body.settings;
  expect((await admin.api('/api/backups/settings', 'PUT', {
    revision, enabled: true, interval_hours: 24, retention: 7, provider: provider === 'local' ? 's3' : 'local',
  })).status).toBe(200);
  expect((await admin.api('/api/backups?revision=' + revision)).status).toBe(409);
  expect((await admin.api('/api/backups/run', 'POST', { revision })).status).toBe(409);
});
