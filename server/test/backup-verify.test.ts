import crypto from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { initDatabase, setSetting } from '../src/db/index.js';
import { createAdminApi, type TestEnv } from './helpers/api.js';
import { startTestServer } from './test-app.js';
import { PanelArchiveService } from '../src/services/panel-archive.service.js';
import { BackupService } from '../src/services/backup.service.js';
import { YandexDiskStorage } from '../src/services/backup-storage.js';
import { encryptSecret } from '../src/services/secrets.service.js';

describe('Проверка целостности резервных копий (PanelArchiveService.verify & BackupService.verifyLatest)', () => {
  let env: TestEnv;
  let admin: ReturnType<typeof createAdminApi>;

  beforeAll(async () => {
    initDatabase();
    env = await startTestServer();
    admin = createAdminApi(env, 'backupverifyadmin');
  });

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await env.close();
  });

  it('PanelArchiveService.verify принимает валидный архив и отклоняет повреждённый или с неверным ключом', () => {
    const key = crypto.randomBytes(32);
    const archive = PanelArchiveService.create(key);
    const result = PanelArchiveService.verify(archive, key);
    expect(result.dbVersion).toBeGreaterThan(0);
    expect(result.panelVersion).toBeTruthy();

    const wrongKey = crypto.randomBytes(32);
    expect(() => PanelArchiveService.verify(archive, wrongKey)).toThrow();

    const tampered = Buffer.from(archive);
    tampered[tampered.length - 1] ^= 0xff;
    expect(() => PanelArchiveService.verify(tampered, key)).toThrow();
  });

  it('POST /api/backups/verify скачивает последний архив, проверяет его и обновляет статус в настройках', async () => {
    setSetting('backup_provider', 'yandex');
    setSetting('backup_yandex_username', 'user@yandex.ru');
    setSetting('backup_yandex_password', encryptSecret('app-pass'));

    const key = Buffer.from(BackupService.recoveryKey(), 'base64');
    const validArchive = PanelArchiveService.create(key);

    setSetting('backup_instance_id', 'a'.repeat(32));
    const name = `dementia-${'a'.repeat(32)}-2026-12-13T10-00-00Z.dpm`;
    vi.spyOn(YandexDiskStorage.prototype, 'list').mockResolvedValue([
      { id: '2', name: `dementia-${'b'.repeat(32)}-2026-12-14T10-00-00Z.dpm`, size: 1, created_at: '2026-12-14T10:00:00Z' },
      { id: '1', name, size: validArchive.length, created_at: '2026-12-13T10:00:00Z' },
    ]);
    vi.spyOn(YandexDiskStorage.prototype, 'download').mockResolvedValue(validArchive);

    const okRes = await admin.api('/api/backups/verify', 'POST');
    expect(okRes.status).toBe(200);
    expect(okRes.body).toMatchObject({
      success: true,
      file: name,
    });

    const settingsAfterOk = BackupService.getSettings();
    expect(settingsAfterOk.last_verified_file).toBe(name);
    expect(settingsAfterOk.restore_check_ms).toBeGreaterThan(0);
    expect(settingsAfterOk.last_verified_at).toBeTruthy();
    expect(settingsAfterOk.last_verify_error).toBeNull();

    const broken = Buffer.from(validArchive);
    broken[broken.length - 1] ^= 0xff;
    vi.spyOn(YandexDiskStorage.prototype, 'download').mockResolvedValue(broken);

    const failRes = await admin.api('/api/backups/verify', 'POST');
    expect(failRes.status).toBe(400);
    expect(failRes.body.success).toBe(false);
    expect(BackupService.getSettings().last_verify_error).toBeTruthy();
  });

  it('разделяет проверку зеркала и основного облака при сбое и смене провайдера', async () => {
    const settings = { enabled: true, provider: 'yandex', interval_hours: 24, retention: 5 };
    const put = (changes: object) => admin.api('/api/backups/settings', 'PUT', { ...settings, ...changes });
    expect((await put({ mirror_retention: -1 })).status).toBe(400);
    expect((await put({ mirror: false })).status).toBe(200);
    const verify = () => admin.api('/api/backups/verify', 'POST', { mirror: true });
    expect((await verify()).status).toBe(400);
    expect((await put({ mirror: true, mirror_retention: 3, mirror_verify: true })).status).toBe(200);
    const owner = 'a'.repeat(32);
    setSetting('backup_instance_id', owner);
    setSetting('backup_last_run', new Date().toISOString());
    const name = `dementia-${owner}-2026-12-15T10-00-00Z.dpm`;
    const archive = PanelArchiveService.create(Buffer.from(BackupService.recoveryKey(), 'base64'));
    const download = vi.fn().mockResolvedValue(archive);
    const mirror = { list: async () => [{ id: 'm', name }], download };
    const primary = { list: async () => [] };
    vi.spyOn(BackupService as any, 'getStorage').mockImplementation(provider => provider === 'google' ? mirror : primary);
    setSetting('backup_yandex_last_verified_at', null);
    expect(await BackupService.verifyIfDue()).toBe(true);
    expect(BackupService.getSettings().last_verify_error).toBeTruthy();
    expect(BackupService.getSettings().mirror_status.last_verified_file).toBe(name);
    expect(await BackupService.verifyIfDue()).toBe(false);
    download.mockResolvedValue(Buffer.from('broken'));
    expect((await verify()).status).toBe(400);
    expect(BackupService.getSettings().mirror_status.last_verify_error).toBeTruthy();
    const { checks } = (await admin.api('/api/backups/settings')).body.settings;
    expect(checks.google.slice(0, 2)).toMatchObject([{ file: name, result: 'integrity' }, { file: name, result: 'success' }]);
    expect(checks.yandex[0]).toMatchObject({ file: null, result: 'list' });
    expect((await put({ provider: 'google' })).body.settings).toMatchObject({
      last_verified_file: name, mirror_retention: 3,
    });
  });

  it('хранит только 20 последних попыток без текста исключения и переживает повреждённую историю', async () => {
    setSetting('backup_provider', 'google');
    setSetting('backup_google_checks', 'broken');
    const storage = { list: async () => { throw new Error('test-private-detail'); } };
    vi.spyOn(BackupService as any, 'getStorage').mockReturnValue(storage);
    for (let i = 0; i < 21; i++) await BackupService.verifyLatest();
    const { checks } = (await admin.api('/api/backups/settings')).body.settings;
    expect(checks.google).toHaveLength(20);
    expect(JSON.stringify(checks)).not.toContain('test-private-detail');
    expect(checks.google[0]).toEqual({ at: expect.any(String), result: 'list', file: null, duration_ms: expect.any(Number) });
  });
});
