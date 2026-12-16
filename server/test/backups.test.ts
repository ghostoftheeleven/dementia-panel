import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { db, getSetting, initDatabase, setSetting } from '../src/db/index.js';
import { PanelArchiveService } from '../src/services/panel-archive.service.js';
import { BackupService, gfsKeep } from '../src/services/backup.service.js';
import { GoogleDriveStorage, YandexDiskStorage, readBackupBody } from '../src/services/backup-storage.js';
import { openArchive, sealArchive } from '../src/utils/migration-archive.js';

const owner = 'a'.repeat(32);
beforeAll(() => {
  initDatabase();
  setSetting('backup_instance_id', owner);
});
afterEach(() => {
  setSetting('backup_last_verified_file', null);
  for (const key of ['backup_mirror', 'backup_mirror_retention', 'backup_google_last_verified_file', 'backup_yandex_last_verified_file']) setSetting(key, null);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const key of ['migration_state', 'migration_expires_at', 'backup_enabled', 'backup_interval_hours', 'backup_retention', 'backup_last_run', 'backup_last_error', 'backup_retry_count', 'backup_next_retry_at']) setSetting(key, null);
});

function backupFile(index: number): { id: string; name: string; createdTime: string; size: string; mimeType: string } {
  const createdTime = new Date(Date.UTC(2026, 0, 1) - index * 60000).toISOString();
  return { id: `file-${index}`, name: `dementia-${owner}-${createdTime.replace(/[:.]/g, '-')}.dpm`, createdTime, size: '1', mimeType: 'application/octet-stream' };
}

function mockCreatedArchive(storage: unknown): void {
  vi.spyOn(PanelArchiveService, 'create').mockReturnValue(Buffer.from('archive'));
  vi.spyOn(BackupService as any, 'getStorage').mockReturnValue(storage);
}

function eventCount(type: string, marker: string): number {
  return (db.prepare('SELECT COUNT(*) AS c FROM events WHERE type = ? AND message LIKE ?').get(type, `%${marker}%`) as { c: number }).c;
}

describe('архив резервной копии', () => {
  it('сохраняет данные без сессий и отклоняет неверный ключ', () => {
    db.prepare("INSERT INTO sessions(token, admin_id, expires_at) SELECT 'test-session', id, '2999-01-01' FROM admins LIMIT 1").run();
    const key = crypto.randomBytes(32);
    const archive = PanelArchiveService.create(key);
    const opened = openArchive(archive, key);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dementia-backup-test-'));
    const file = path.join(dir, 'snapshot.db');
    fs.writeFileSync(file, opened.files['demension.db']!);
    const snapshot = new DatabaseSync(file, { readOnly: true });
    expect((snapshot.prepare('SELECT COUNT(*) AS c FROM sessions').get() as { c: number }).c).toBe(0);
    snapshot.close();
    fs.rmSync(dir, { recursive: true, force: true });
    expect(opened.files['secret.key']).toBeDefined();
    expect(opened.files['demension.db']!.length).toBeGreaterThan(1000);
    expect(() => openArchive(archive, crypto.randomBytes(32))).toThrow('неверный код');
    expect(archive.equals(sealArchive(opened, key))).toBe(false);
  });
});

describe('облачные хранилища', () => {
  it('защищает последний снимок каждого периода UTC сверх обычной ротации', () => {
    const end = Date.UTC(2026, 11, 16, 15, 30);
    const times = Array.from({ length: 400 * 48 }, (_, i) => end - i * 1800000);
    const keep = gfsKeep(times);
    expect(keep.has(end)).toBe(true);
    expect(keep.has(times[1])).toBe(false);
    expect(keep.has(Date.UTC(2026, 11, 13, 23, 30))).toBe(true);
    expect(keep.has(Date.UTC(2026, 0, 31, 23, 30))).toBe(true);
    expect(keep.has(Date.UTC(2025, 11, 31, 23, 30))).toBe(false);
  });

  it('ротирует зеркало только по явному лимиту и защищает проверенный файл каждого провайдера', async () => {
    const files = [0, 1, 2, 3].map(backupFile);
    const primary = { upload: vi.fn(), list: vi.fn().mockResolvedValue(files), delete: vi.fn() };
    const mirror = { upload: vi.fn(), list: vi.fn().mockResolvedValue(files), delete: vi.fn() };
    vi.spyOn(PanelArchiveService, 'create').mockReturnValue(Buffer.from('archive'));
    vi.spyOn(BackupService as any, 'getStorage').mockImplementation(provider => provider === 'google' ? mirror : primary);
    setSetting('backup_mirror', '1');
    setSetting('backup_retention', '1');
    setSetting('backup_google_last_verified_file', files[2].name);
    setSetting('backup_yandex_last_verified_file', files[3].name);
    await BackupService.runNow();
    expect(mirror.list).not.toHaveBeenCalled();
    expect(primary.delete.mock.calls).toEqual([['file-1'], ['file-2']]);
    setSetting('backup_mirror_retention', '2');
    expect(await BackupService.runNow()).toEqual({ success: true });
    expect(mirror.delete.mock.calls).toEqual([['file-3']]);
    mirror.list.mockRejectedValue(new Error('offline'));
    expect(await BackupService.runNow()).toMatchObject({ success: true, error: expect.stringContaining('зеркал') });
    primary.upload.mockRejectedValue(new Error('offline'));
    expect((await BackupService.runNow()).success).toBe(false);
    expect(mirror.list).toHaveBeenCalledTimes(2);
  });

  it('ошибка второго хранилища не отменяет успешную отправку в основное', async () => {
    const primary = { upload: vi.fn(), list: vi.fn().mockResolvedValue([]) };
    const secondary = { upload: vi.fn().mockRejectedValue(new Error('unavailable')) };
    setSetting('backup_mirror', '1');
    vi.spyOn(PanelArchiveService, 'create').mockReturnValue(Buffer.from('archive'));
    vi.spyOn(BackupService as any, 'getStorage').mockReturnValueOnce(primary).mockReturnValueOnce(secondary);
    const result = await BackupService.runNow();
    expect(result.success).toBe(true);
    expect(result.error).toContain('дополнительное');
    expect(primary.upload.mock.calls[0]).toEqual(secondary.upload.mock.calls[0]);
    expect(getSetting('backup_last_run')).toBeTruthy();
  });
  it('ограничивает размер скачиваемой копии по Content-Length и по фактическому потоку', async () => {
    await expect(readBackupBody(new Response('ok', { headers: { 'content-length': '101' } }), 100)).rejects.toThrow(/слишком большой/);

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(60));
        controller.enqueue(new Uint8Array(60));
        controller.close();
      },
    });
    await expect(readBackupBody(new Response(stream), 100)).rejects.toThrow(/слишком большой/);
    await expect(readBackupBody(new Response(new Uint8Array(100)), 100)).resolves.toHaveLength(100);
  });

  it('скачивание из Яндекс Диска использует переопределяемый лимит размера', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('01234567890', { status: 200, headers: { 'content-length': '11' } }));
    vi.stubGlobal('fetch', fetchMock);
    const storage = new YandexDiskStorage({ username: 'user', password: 'app-password' }, 10);
    await expect(storage.download('dementia-2026-01-01T00-00-00Z.dpm')).rejects.toThrow(/слишком большой/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][1].method).toBe('GET');
  });

  it('Яндекс Диск использует WebDAV и Basic-авторизацию', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('', { status: 201 }))
      .mockResolvedValueOnce(new Response('', { status: 207 }));
    vi.stubGlobal('fetch', fetchMock);
    const storage = new YandexDiskStorage({ username: 'user', password: 'app-password' });
    await storage.test();
    expect(fetchMock.mock.calls[0][0]).toBe('https://webdav.yandex.ru/dementia-panel/');
    expect(fetchMock.mock.calls[0][1].method).toBe('MKCOL');
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe(`Basic ${Buffer.from('user:app-password').toString('base64')}`);
  });

  it('Google Drive обновляет OAuth-токен и запрашивает страницу списка', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ access_token: 'access', expires_in: 3600 }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ files: [{ id: 'file1', name: 'a.dpm', createdTime: '2026-01-01T00:00:00Z', size: '12' }] }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const storage = new GoogleDriveStorage({ client_id: 'client', client_secret: 'secret', refresh_token: 'refresh', folder_id: 'folder' });
    expect(await storage.list()).toEqual([]);
    const tokenRequest = fetchMock.mock.calls[0];
    expect(tokenRequest[0]).toBe('https://oauth2.googleapis.com/token');
    expect(String(tokenRequest[1].body)).toContain('refresh_token=refresh');
    expect(fetchMock.mock.calls[1][1].headers.Authorization).toBe('Bearer access');
    expect(fetchMock.mock.calls[1][0]).toContain('pageSize=100');
  });

  it('WebDAV возвращает более ста архивов и отфильтровывает посторонние элементы', async () => {
    const files = Array.from({ length: 101 }, (_, index) => backupFile(index));
    const entry = (name: string, modified: string, collection = false) => `<d:response><d:href>/dementia-panel/${name}</d:href><d:getlastmodified>${modified}</d:getlastmodified><d:getcontentlength>1</d:getcontentlength>${collection ? '<d:resourcetype><d:collection/></d:resourcetype>' : '<d:resourcetype/>'}</d:response>`;
    const collectionName = 'dementia-2025-12-31T00-00-00Z.dpm';
    const xml = `<d:multistatus>${entry('notes.txt', files[0].createdTime)}${files.map((file) => entry(file.name, file.createdTime)).join('')}${entry(collectionName, files[0].createdTime, true)}</d:multistatus>`;
    const fetchMock = vi.fn().mockResolvedValue(new Response(xml, { status: 207 }));
    vi.stubGlobal('fetch', fetchMock);

    const listed = await new YandexDiskStorage({ username: 'user', password: 'app-password' }).list();

    expect(listed).toHaveLength(101);
    expect(listed.map((file) => file.name)).not.toContain('notes.txt');
    expect(listed.map((file) => file.name)).not.toContain(collectionName);
    const remove = vi.fn().mockResolvedValue(undefined);
    await BackupService.prune({ list: vi.fn().mockResolvedValue(listed), delete: remove } as never, 100);
    expect(remove).toHaveBeenCalledExactlyOnceWith(files[100].name);
  });

  it('Google Drive обходит все страницы и не возвращает посторонние или повторные файлы', async () => {
    const files = Array.from({ length: 101 }, (_, index) => backupFile(index));
    const foreignText = { id: 'foreign-text', name: 'notes.txt', createdTime: files[0].createdTime, size: '1', mimeType: 'application/octet-stream' };
    const foreignDpm = { id: 'foreign-dpm', name: 'dementia-important.dpm', createdTime: files[0].createdTime, size: '1', mimeType: 'application/octet-stream' };
    const folderWithArchiveName = { id: 'folder-archive', name: files[0].name, createdTime: files[0].createdTime, size: '1', mimeType: 'application/vnd.google-apps.folder' };
    const shortcutWithArchiveName = { id: 'shortcut-archive', name: files[0].name, createdTime: files[0].createdTime, size: '1', mimeType: 'application/vnd.google-apps.shortcut' };
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ access_token: 'access', expires_in: 3600 }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ files: [...files.slice(0, 99), foreignText, folderWithArchiveName], nextPageToken: 'page-2' }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ files: [...files.slice(99), foreignDpm, shortcutWithArchiveName, files[0]] }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const listed = await new GoogleDriveStorage({ client_id: 'client', client_secret: 'secret', refresh_token: 'refresh', folder_id: 'folder' }).list();

    expect(listed.map((file) => file.id)).toEqual(files.map((file) => file.id));
    expect(listed).toHaveLength(101);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const firstListUrl = new URL(fetchMock.mock.calls[1][0]);
    expect(firstListUrl.searchParams.get('q')).toContain("name contains 'dementia-'");
    expect(firstListUrl.searchParams.get('q')).toContain("mimeType != 'application/vnd.google-apps.folder'");
    expect(firstListUrl.searchParams.get('q')).toContain("mimeType != 'application/vnd.google-apps.shortcut'");
    expect(firstListUrl.searchParams.get('fields')).toContain('mimeType');
    expect(new URL(fetchMock.mock.calls[2][0]).searchParams.get('pageToken')).toBe('page-2');
    const remove = vi.fn().mockResolvedValue(undefined);
    await BackupService.prune({ list: vi.fn().mockResolvedValue(listed), delete: remove } as never, 100);
    expect(remove).toHaveBeenCalledExactlyOnceWith('file-100');
  });

  it('Google Drive отклоняет повторный токен страницы вместо бесконечного обхода', async () => {
    const page = JSON.stringify({ files: [], nextPageToken: 'repeat' });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ access_token: 'access', expires_in: 3600 }), { status: 200 }))
      .mockResolvedValueOnce(new Response(page, { status: 200 }))
      .mockResolvedValueOnce(new Response(page, { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(new GoogleDriveStorage({ client_id: 'client', client_secret: 'secret', refresh_token: 'refresh' }).list()).rejects.toThrow(/повторный токен/);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});

describe('расписание резервных копий', () => {
  it('не запускает параллельные копии и останавливается при переносе', async () => {
    let release: (() => void) | undefined;
    const create = vi.spyOn(PanelArchiveService, 'create').mockImplementation(() => new Promise<Buffer>((resolve) => { release = () => resolve(Buffer.from('archive')); }) as never);
    const storage = { upload: vi.fn().mockResolvedValue(undefined), list: vi.fn().mockResolvedValue([]) };
    const getStorage = vi.spyOn(BackupService as any, 'getStorage').mockReturnValue(storage);
    setSetting('backup_enabled', '1');
    const first = BackupService.runNow();
    expect(await BackupService.runNow()).toEqual({ success: false, error: 'Резервное копирование уже выполняется' });
    release!();
    expect((await first).success).toBe(true);
    create.mockRestore(); getStorage.mockRestore();

    setSetting('migration_state', 'exporting');
    setSetting('migration_expires_at', new Date(Date.now() + 60000).toISOString());
    expect(await BackupService.runIfDue()).toBe(false);
  });

  it('ошибка upload считается ошибкой создания копии и не засчитывает запуск', async () => {
    const storage = { upload: vi.fn().mockRejectedValue(new Error('upload boom')), list: vi.fn(), delete: vi.fn() };
    mockCreatedArchive(storage);

    const result = await BackupService.runNow();

    expect(result.success).toBe(false);
    expect(result.error).toContain('upload boom');
    expect(getSetting('backup_last_run')).toBeNull();
    expect(getSetting('backup_last_error')).toContain('upload boom');
    expect(storage.list).not.toHaveBeenCalled();
    expect(eventCount('backup.failed', 'upload boom')).toBe(1);
  });

  it('после ошибки upload повторяет автоматическую копию с нарастающей паузой и сбрасывает её после успеха', async () => {
    vi.useFakeTimers();
    const start = Date.UTC(2026, 1, 1, 12, 0, 0);
    vi.setSystemTime(start);
    const upload = vi.fn()
      .mockRejectedValueOnce(new Error('upload boom'))
      .mockRejectedValueOnce(new Error('upload boom'))
      .mockResolvedValueOnce(undefined);
    const storage = { upload, list: vi.fn().mockResolvedValue([]), delete: vi.fn() };
    mockCreatedArchive(storage);
    setSetting('backup_enabled', '1');
    setSetting('backup_interval_hours', '24');

    expect(await BackupService.runIfDue()).toBe(true);
    expect(upload).toHaveBeenCalledTimes(1);
    expect(Date.parse(getSetting('backup_next_retry_at')!) - start).toBe(5 * 60_000);

    vi.setSystemTime(start + 5 * 60_000 - 1);
    expect(await BackupService.runIfDue()).toBe(false);
    expect(upload).toHaveBeenCalledTimes(1);

    vi.setSystemTime(start + 5 * 60_000);
    expect(await BackupService.runIfDue()).toBe(true);
    expect(upload).toHaveBeenCalledTimes(2);
    expect(Date.parse(getSetting('backup_next_retry_at')!) - (start + 5 * 60_000)).toBe(10 * 60_000);

    vi.setSystemTime(start + 14 * 60_000);
    expect(await BackupService.runIfDue()).toBe(false);
    expect(upload).toHaveBeenCalledTimes(2);

    vi.setSystemTime(start + 15 * 60_000);
    expect(await BackupService.runIfDue()).toBe(true);
    expect(upload).toHaveBeenCalledTimes(3);
    expect(getSetting('backup_retry_count')).toBeNull();
    expect(getSetting('backup_next_retry_at')).toBeNull();
    expect(getSetting('backup_last_error')).toBeNull();
  });

  it('ошибка list при ротации сохраняет успешную загрузку и не вызывает повторный upload каждый тик', async () => {
    const upload = vi.fn().mockResolvedValue(undefined);
    const storage = { upload, list: vi.fn().mockRejectedValue(new Error('list boom')), delete: vi.fn() };
    mockCreatedArchive(storage);
    setSetting('backup_enabled', '1');
    setSetting('backup_interval_hours', '24');
    setSetting('backup_retention', '100');

    const result = await BackupService.runNow();

    expect(result.success).toBe(true);
    expect(result.error).toContain('ротация не выполнена');
    expect(result.error).toContain('list boom');
    expect(getSetting('backup_last_run')).not.toBeNull();
    expect(getSetting('backup_last_error')).toBe(result.error);
    expect(eventCount('backup.prune_failed', 'list boom')).toBe(1);
    expect(eventCount('backup.failed', 'list boom')).toBe(0);
    expect(await BackupService.runIfDue()).toBe(false);
    expect(upload).toHaveBeenCalledTimes(1);
  });

  it('ошибка delete при ротации не выдаёт ложный провал загрузки', async () => {
    const files = [backupFile(0), backupFile(1)].map((file) => ({ id: file.id, name: file.name, created_at: file.createdTime, size: 1 }));
    const remove = vi.fn().mockRejectedValue(new Error('delete boom'));
    const storage = { upload: vi.fn().mockResolvedValue(undefined), list: vi.fn().mockResolvedValue(files), delete: remove };
    mockCreatedArchive(storage);
    setSetting('backup_retention', '1');

    const result = await BackupService.runNow();

    expect(result.success).toBe(true);
    expect(result.error).toContain('delete boom');
    expect(remove).toHaveBeenCalledExactlyOnceWith('file-1');
    expect(getSetting('backup_last_run')).not.toBeNull();
    expect(getSetting('backup_last_error')).toContain('delete boom');
    expect(eventCount('backup.prune_failed', 'delete boom')).toBe(1);
    expect(eventCount('backup.failed', 'delete boom')).toBe(0);
  });

  it('не смешивает панели, оставляет старые архивы для скачивания и сохраняет проверенную копию до следующей проверки', async () => {
    const files = [0, 1, 2].map(backupFile);
    const legacy = { ...files[2], id: 'legacy', name: files[2].name.replace(`${owner}-`, '') };
    const other = { ...files[2], id: 'other', name: files[2].name.replace(owner, 'b'.repeat(32)) };
    const storage = { list: async () => [...files, legacy, other], delete: vi.fn() };
    mockCreatedArchive(storage);
    expect(await BackupService.list()).toEqual([...files, { ...legacy, legacy: true }]);
    setSetting('backup_last_verified_file', files[2].name);
    await BackupService.prune(storage as never, 1);
    expect(storage.delete.mock.calls).toEqual([['file-1']]);
    setSetting('backup_last_verified_file', files[0].name);
    await BackupService.prune(storage as never, 1);
    expect(storage.delete).toHaveBeenCalledWith('file-2');
  });

  it('удаляет только архивы панели сверх лимита хранения', async () => {
    const files = [backupFile(0), backupFile(1), backupFile(2)].map((file) => ({ id: file.id, name: file.name, created_at: file.createdTime, size: 1 }));
    const storage = {
      list: vi.fn().mockResolvedValue([...files, { id: 'foreign', name: 'notes.txt', created_at: '2025-01-01T00:00:00Z', size: 1 }]),
      delete: vi.fn().mockResolvedValue(undefined),
    };
    await BackupService.prune(storage as never, 2);
    expect(storage.delete).toHaveBeenCalledExactlyOnceWith('file-2');
  });

  it('при неизвестной дате провайдера определяет свежесть архива по времени в его имени', async () => {
    const fileAt = (iso: string, id: string, createdAt: string) => ({
      id,
      name: `dementia-${owner}-${iso.replace(/[:.]/g, '-')}.dpm`,
      created_at: createdAt,
      size: 1,
    });
    const oldest = fileAt('2026-01-01T00:00:00.000Z', 'oldest', '2026-01-01T00:00:01.000Z');
    const middle = fileAt('2026-01-02T00:00:00.000Z', 'middle', '2026-01-02T00:00:01.000Z');
    const newestWithoutProviderDate = fileAt('2026-01-03T00:00:00.000Z', 'newest', '');
    const storage = {
      list: vi.fn().mockResolvedValue([oldest, middle, newestWithoutProviderDate]),
      delete: vi.fn().mockResolvedValue(undefined),
    };

    await BackupService.prune(storage as never, 2);

    expect(storage.delete).toHaveBeenCalledExactlyOnceWith('oldest');
  });
});
