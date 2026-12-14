import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { db, initDatabase } from '../src/db/index.js';
import { createAdminApi } from './helpers/api.js';
import { startTestServer, type TestEnv } from './test-app.js';
import { interruptSyncJobs, listSyncJobs } from '../src/services/sync-jobs.js';
import { ProvisionService } from '../src/services/provision.service.js';

let env: TestEnv;
beforeAll(async () => {
  initDatabase();
  env = await startTestServer();
});
afterAll(async () => { await env.close(); });

it('группирует дубли, хранит частичный результат и не запускает две группы одновременно', async () => {
  const { api } = createAdminApi(env, 'jobadmin');
  const created = await api('/api/servers', 'POST', { name: 'job', host: '203.0.113.77', ssh_user: 'root', ssh_password: 'test' });
  expect(created.status).toBe(201);
  const id = created.body.id;
  db.prepare("UPDATE servers SET status='online' WHERE id=?").run(id);
  const url = '/api/servers/operations';
  expect((await api(url, 'POST', {server_ids: []})).status).toBe(400);
  let release!: () => void;
  const sync = vi.spyOn(ProvisionService, 'requestSync').mockImplementation(() => new Promise<{ success: boolean }>(resolve => { release = () => resolve({ success: true }); }));
  try {
    expect((await api(url, 'POST', {server_ids: [id, id, id + 1]})).status).toBe(202);
    expect((await api(url, 'POST', {server_ids: [id]})).status).toBe(409);
    expect(sync).toHaveBeenCalledTimes(1);
    release();
    await vi.waitFor(() => expect(listSyncJobs()[0].finished_at).toBeTruthy());
    const jobs = await api(url);
    expect(jobs.body[0]).toMatchObject({ actor: 'jobadmin', items: [
      {server_id: id, state: 'done'}, {server_id: id + 1, state: 'failed'},
    ] });
    sync.mockResolvedValue({success: false, error: 'Ошибка применения'});
    const bulk = await api('/api/servers/bulk', 'POST', { action: 'sync', server_ids: [id] });
    expect(bulk.body.results[0].ok).toBe(false);
    await api(url, 'POST', {server_ids: [id]});
    await vi.waitFor(() => expect(listSyncJobs()[0].items[0].state).toBe('failed'));
  } finally {
    release?.();
    sync.mockRestore();
  }
});

it('после перезапуска прерванные команды не отправляются повторно', () => {
  db.exec("INSERT INTO sync_jobs(actor,created_at) VALUES ('admin','test'); INSERT INTO sync_items(job_id, server_id) VALUES(last_insert_rowid(), 42)");
  interruptSyncJobs();
  expect(listSyncJobs()[0].items[0].state).toBe('failed');
});
