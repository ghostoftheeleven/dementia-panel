import { expect, it } from 'vitest';
import { db, initDatabase } from '../src/db/index.js';
import { insertClient, insertServer } from './helpers/db.js';
import { ProviderService } from '../src/services/provider.service.js';

it('расход ноды учитывает только новые байты, переживает сброс и удаление пира, обнуляется в новом месяце', () => {
  initDatabase();
  const id = insertServer();
  const client = insertClient(id);
  const usage = () => ProviderService.list().find(t => t.target_type === 'node' && t.target_id === id)?.month_usage;
  const update = db.prepare('UPDATE clients SET total_rx=?, total_tx=? WHERE id=?');
  update.run(200, 300, client.id);
  update.run(200, 330, client.id);
  update.run(0, 0, client.id);
  expect(usage()).toEqual({ bytes: 530, clients: 1 });
  db.exec("UPDATE node_month_usage SET month='2020-01'");
  expect(usage()).toEqual({ bytes: 0, clients: 0 });
  update.run(5, 10, client.id);
  db.prepare('DELETE FROM clients WHERE id=?').run(client.id);
  expect(usage()).toEqual({ bytes: 15, clients: 1 });
});
