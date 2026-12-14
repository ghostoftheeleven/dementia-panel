import { expect, it } from 'vitest';
import { db, initDatabase } from '../src/db/index.js';
import { insertServer, insertSubscriber, insertClient } from './helpers/db.js';
import { createAdminApi } from './helpers/api.js';
import { startTestServer } from './test-app.js';

it('диагностика объясняет исключение и лимит без токенов и ключей', async () => {
  initDatabase();
  const env = await startTestServer();
  try {
    const admin = createAdminApi(env, 'diagnostics');
    const sub = insertSubscriber({trafficLimit: 100});
    const client = insertClient(insertServer(), {subscriberId: sub});
    db.prepare('UPDATE clients SET enabled=0, total_tx=100 WHERE id=?').run(client.id);
    const result = await admin.api('/api/subscribers/' + sub + '/diagnostics');
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ remaining: 0, reasons: ['Лимит исчерпан'], nodes: [{reason: 'Клиент выключен'}] });
    expect(JSON.stringify(result.body)).not.toMatch(/token|private_key|public_key|password|uuid/i);
  } finally { await env.close(); }
});
