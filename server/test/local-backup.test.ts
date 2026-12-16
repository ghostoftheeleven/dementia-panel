import { afterAll, beforeAll, expect, it } from 'vitest';
import { symlink, writeFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { dataDir } from '../src/config.js';
import { initDatabase } from '../src/db/index.js';
import { LocalBackupStorage } from '../src/services/local-backup-storage.js';
import { createAdminApi } from './helpers/api.js';
import { startTestServer, type TestEnv } from './test-app.js';

let env: TestEnv;
beforeAll(async () => { initDatabase(); env = await startTestServer(); });
afterAll(() => env.close());

it('проверяет архив с диска и запрещает совпадение назначений', async () => {
  const { api } = createAdminApi(env, 'localbackupadmin');
  const settings = { provider: 'local', enabled: false, retention: 1, interval_hours: 24 };
  expect((await api('/api/backups/settings', 'PUT', { ...settings, mirror_provider: 'local' })).status).toBe(400);
  expect((await api('/api/backups/settings', 'PUT', { ...settings, mirror_provider: 'google' })).status).toBe(200);
  expect((await api('/api/backups/run', 'POST')).status).toBe(200);
  expect((await api('/api/backups/verify', 'POST')).status).toBe(200);
  expect((await api('/api/overview/operations')).body).toMatchObject([
    { kind: 'verify', state: 'success' }, { kind: 'backup', state: 'success' },
  ]);
  const files = (await api('/api/backups')).body.backups;
  expect(files).toHaveLength(1);
  const store = new LocalBackupStorage();
  await expect(store.upload(files[0].name, Buffer.from('bad'))).rejects.toThrow();
  expect((await store.download(files[0].name)).length).toBe(files[0].size);
  expect((await api('/api/backups/settings')).body.settings.checks.local[0].result).toBe('success');
  expect((await api('/api/backups/' + files[0].id, 'DELETE')).status).toBe(200);
  expect(await readdir(path.join(dataDir, 'archives'))).toEqual([]);
}, 30000);

it('не читает ссылки и файлы вне каталога', async () => {
  const store = new LocalBackupStorage();
  await store.test();
  const id = 'dementia-2026-12-16T10-00-00Z.dpm';
  await writeFile(path.join(dataDir, 'outside'), 'private');
  await symlink(path.join(dataDir, 'outside'), path.join(dataDir, 'archives', id));
  expect(await store.list()).toEqual([]);
  await expect(store.download(id)).rejects.toThrow();
  await expect(store.download('../outside')).rejects.toThrow();
});
