import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { initDatabase } from '../src/db/index.js';
import { createAdminApi, type TestEnv } from './helpers/api.js';
import { startTestServer } from './test-app.js';

describe('Теги серверов и групповые операции (/api/servers/:id/tags, /api/servers/bulk)', () => {
  let env: TestEnv;
  let admin: ReturnType<typeof createAdminApi>;

  beforeAll(async () => {
    initDatabase();
    env = await startTestServer();
    admin = createAdminApi(env, 'tagsadmin');
  });

  afterAll(async () => {
    await env.close();
  });

  it('назначает теги, фильтрует GET /api/servers?tag=..., добавляет/удаляет теги массово и синхронизирует', async () => {
    const s1 = await admin.api('/api/servers', 'POST', {
      name: 'EU-1',
      host: '203.0.113.10',
      ssh_user: 'root',
      ssh_password: 'secret-password-1',
    });
    const s2 = await admin.api('/api/servers', 'POST', {
      name: 'RU-Bridge-1',
      host: '203.0.113.20',
      ssh_user: 'root',
      ssh_password: 'secret-password-2',
    });
    expect(s1.status).toBe(201);
    expect(s2.status).toBe(201);

    const setTags = await admin.api(`/api/servers/${s1.body.id}/tags`, 'PUT', {
      tags: [' EU-Выход ', 'eu-выход', 'Prod'],
    });
    expect(setTags.status).toBe(200);
    expect(setTags.body.tags).toEqual(['EU-Выход', 'Prod']);

    const filtered = await admin.api('/api/servers?tag=prod');
    expect(filtered.status).toBe(200);
    expect(filtered.body.map((s: { id: number }) => s.id)).toEqual([s1.body.id]);

    // Массовое добавление тега
    const bulkAdd = await admin.api('/api/servers/bulk', 'POST', {
      action: 'add_tag',
      server_ids: [s1.body.id, s2.body.id],
      tag: 'Batch-A',
    });
    expect(bulkAdd.status).toBe(200);
    expect(bulkAdd.body.updated_ids).toEqual([s1.body.id, s2.body.id]);

    const bothTagged = await admin.api('/api/servers?tag=batch-a');
    expect(bothTagged.body.length).toBe(2);

    // Массовое удаление тега
    const bulkRemove = await admin.api('/api/servers/bulk', 'POST', {
      action: 'remove_tag',
      server_ids: [s2.body.id],
      tag: 'batch-a',
    });
    expect(bulkRemove.status).toBe(200);
    expect((await admin.api('/api/servers?tag=batch-a')).body.map((s: { id: number }) => s.id)).toEqual([s1.body.id]);

    // Массовая синхронизация неустановленных серверов возвращает структурированный отчёт без 500
    const bulkSync = await admin.api('/api/servers/bulk', 'POST', {
      action: 'sync',
      server_ids: [s1.body.id, s2.body.id],
    });
    expect(bulkSync.status).toBe(200);
    expect(bulkSync.body.results).toHaveLength(2);
    expect(bulkSync.body.results.every((r: { ok: boolean }) => r.ok === false)).toBe(true);
  });
});
