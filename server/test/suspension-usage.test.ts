import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { db, initDatabase } from '../src/db/index.js';
import { PartnerService } from '../src/services/partner.service.js';
import { ProvisionService } from '../src/services/provision.service.js';
import { SubscriptionService } from '../src/services/subscription.service.js';
import { insertClient, insertServer, insertSubscriber } from './helpers/db.js';

beforeAll(() => {
  initDatabase();
});

afterEach(() => {
  vi.restoreAllMocks();
});

function sqlCalls(spy: ReturnType<typeof vi.spyOn>): string[] {
  return spy.mock.calls.map(([sql]) => String(sql));
}

function insertPartner(options: { trafficLimit?: number; suspended?: number } = {}): number {
  const suffix = Math.random().toString(36).slice(2);
  const result = db.prepare(`
    INSERT INTO partners (name, token_hash, token_hint, suspended, traffic_limit)
    VALUES (?, ?, ?, ?, ?)
  `).run(`partner-${suffix}`, `hash-${suffix}`, 'h', options.suspended ?? 0, options.trafficLimit ?? 0);
  return Number(result.lastInsertRowid);
}

function setClientUsage(clientId: number, rx: number, tx: number, partnerId?: number): void {
  db.prepare('UPDATE clients SET total_rx = ?, total_tx = ?, partner_id = ? WHERE id = ?').run(rx, tx, partnerId ?? null, clientId);
}

describe('полный пересчёт приостановки подписчиков', () => {
  it('читает трафик одним запросом GROUP BY независимо от числа подписчиков', () => {
    const server = insertServer();
    for (let i = 0; i < 4; i++) {
      const subscriber = insertSubscriber();
      insertClient(server, { subscriberId: subscriber });
    }

    const spy = vi.spyOn(db, 'prepare');
    try {
      SubscriptionService.refreshSuspension();
      const clientQueries = sqlCalls(spy).filter((sql) => sql.includes('FROM clients'));
      expect(clientQueries).toHaveLength(1);
      expect(clientQueries[0]).toContain('GROUP BY subscriber_id');
      expect(clientQueries[0]).not.toContain('WHERE subscriber_id = ?');
    } finally {
      spy.mockRestore();
    }
  });

  it('точечный пересчёт одного подписчика по-прежнему использует его трафик и не трогает остальных', () => {
    vi.spyOn(ProvisionService, 'requestSync').mockResolvedValue({ success: true });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const server = insertServer();
    const target = insertSubscriber({ trafficLimit: 100 });
    const other = insertSubscriber({ trafficLimit: 100 });
    const targetClient = insertClient(server, { subscriberId: target });
    const otherClient = insertClient(server, { subscriberId: other });
    setClientUsage(targetClient.id, 60, 40);
    setClientUsage(otherClient.id, 10, 10);

    SubscriptionService.refreshSuspension(target);

    expect(db.prepare('SELECT suspended FROM subscribers WHERE id = ?').get(target)).toEqual({ suspended: 1 });
    expect(db.prepare('SELECT suspended FROM subscribers WHERE id = ?').get(other)).toEqual({ suspended: 0 });
  });

  it('подписчик без клиентов имеет нулевое использование и возобновляется полным проходом', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const subscriber = insertSubscriber({ trafficLimit: 1 });
    db.prepare('UPDATE subscribers SET suspended = 1 WHERE id = ?').run(subscriber);

    SubscriptionService.refreshSuspension();

    expect(db.prepare('SELECT suspended FROM subscribers WHERE id = ?').get(subscriber)).toEqual({ suspended: 0 });
  });
});

describe('полный пересчёт приостановки партнёров', () => {
  it('читает трафик одним запросом GROUP BY независимо от числа партнёров', () => {
    const server = insertServer();
    for (let i = 0; i < 4; i++) {
      const partner = insertPartner();
      const client = insertClient(server);
      setClientUsage(client.id, 0, 0, partner);
    }

    const spy = vi.spyOn(db, 'prepare');
    try {
      PartnerService.refreshSuspension();
      const clientQueries = sqlCalls(spy).filter((sql) => sql.includes('FROM clients'));
      expect(clientQueries).toHaveLength(1);
      expect(clientQueries[0]).toContain('GROUP BY partner_id');
      expect(clientQueries[0]).not.toContain('WHERE partner_id = ?');
    } finally {
      spy.mockRestore();
    }
  });

  it('суммирует клиентов каждого партнёра отдельно, а партнёр без клиентов считается нулевым', () => {
    vi.spyOn(ProvisionService, 'requestSync').mockResolvedValue({ success: true });
    const server = insertServer();
    const over = insertPartner({ trafficLimit: 100 });
    const below = insertPartner({ trafficLimit: 100 });
    const empty = insertPartner({ trafficLimit: 1, suspended: 1 });
    const first = insertClient(server);
    const second = insertClient(server);
    const other = insertClient(server);
    setClientUsage(first.id, 40, 20, over);
    setClientUsage(second.id, 30, 20, over);
    setClientUsage(other.id, 10, 10, below);

    PartnerService.refreshSuspension();

    const states = db.prepare('SELECT id, suspended FROM partners WHERE id IN (?, ?, ?) ORDER BY id').all(over, below, empty) as { id: number; suspended: number }[];
    expect(states).toEqual([
      { id: over, suspended: 1 },
      { id: below, suspended: 0 },
      { id: empty, suspended: 0 },
    ]);
  });
});
