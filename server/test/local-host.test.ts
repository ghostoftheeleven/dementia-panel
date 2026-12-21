import { afterEach, expect, it, vi } from 'vitest';
import { initDatabase, db } from '../src/db/index.js';
import { listHosts } from '../src/services/agents.service.js';

afterEach(() => vi.unstubAllEnvs());

it('показывает локальный Linux-хост без создания VPN, повторной регистрации и переноса идентичности', () => {
  initDatabase();
  vi.stubEnv('VELAFALL_PANEL_ONLY', '0');
  for (let i = 0; i < 2; i++) {
    const hosts = listHosts();
    if (process.platform === 'linux') {
      expect(hosts).toHaveLength(1);
      expect(hosts[0]).toMatchObject({ id: 0, kind: 'local', online: true });
      expect(hosts[0].metrics.memoryTotalBytes).toBeGreaterThan(0);
    } else expect(hosts).toEqual([]);
  }
  vi.stubEnv('VELAFALL_PANEL_ONLY', '1');
  expect(listHosts()).toEqual([]);
  for (const table of ['hosts','servers','clients']) expect(db.prepare('SELECT * FROM ' + table).all()).toEqual([]);
});
