import { afterAll, beforeAll, expect, it } from 'vitest';
import { db, initDatabase } from '../src/db/index.js';
import { createAdminApi } from './helpers/api.js';
import { insertClient, insertServer } from './helpers/db.js';
import { startTestServer, type TestEnv } from './test-app.js';

let env: TestEnv;
beforeAll(async () => {
  initDatabase(37);
  const server = insertServer();
  const client = insertClient(server);
  const update = db.prepare('UPDATE clients SET total_rx=?, total_tx=? WHERE id=?');
  update.run(100, 200, client.id);
  initDatabase();
  db.prepare('INSERT INTO traffic_hours VALUES (0,1,2)').run();
  update.run(130, 270, client.id);
  update.run(10, 300, client.id);
  db.prepare(`INSERT INTO server_plugin_instances(server_id,plugin_id,container_name,config_json,last_error)
    VALUES (?,'sample','example','{"private":"not-public"}','not-public')`).run(server);
  env = await startTestServer();
});
afterAll(() => env.close());

it('после обновления считает только прирост, не отдаёт конфигурацию сервиса и удаляет старые часы', async () => {
  const { api } = createAdminApi(env, 'overview');
  const result = await api('/api/overview');
  expect(result.status).toBe(200);
  expect(result.body.traffic).toEqual([{ hour: result.body.hour, rx: 30, tx: 100 }]);
  expect(db.prepare('SELECT hour FROM traffic_hours WHERE hour=0').get()).toBeUndefined();
  expect(result.body.services[0].plugin_id).toBe('sample');
  expect(JSON.stringify(result.body)).not.toContain('not-public');
});
