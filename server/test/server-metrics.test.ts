import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { db, initDatabase } from '../src/db/index.js';
import {
  ServerMetricsService,
  downsamplePoints,
  parseServerMetrics,
} from '../src/services/server-metrics.service.js';
import { ProvisionService } from '../src/services/provision.service.js';
import { TelegramService } from '../src/services/telegram.service.js';
import { createAdminApi } from './helpers/api.js';
import { stubSsh } from './helpers/ssh-stub.js';
import { startTestServer } from './test-app.js';

let env: Awaited<ReturnType<typeof startTestServer>>;
let admin: ReturnType<typeof createAdminApi>;

beforeAll(async () => {
  initDatabase();
  env = await startTestServer();
  admin = createAdminApi(env, 'metrics');
});

afterAll(async () => {
  await env.close();
});

afterEach(() => {
  vi.restoreAllMocks();
  ServerMetricsService.resetState();
});

let counter = 0;
async function addServer(name?: string) {
  const n = ++counter;
  const res = await admin.api('/api/servers', 'POST', {
    name: name ?? `metrics-node-${n}`,
    host: `metrics-${n}.example.com`,
    ssh_password: 'metrics-password',
  });
  expect(res.status).toBe(201);
  return res.body as { id: number; name: string };
}

function sampleStdout(opts: {
  cpuLine?: string;
  load?: string;
  cores?: number;
  memTotalKiB?: number;
  memAvailKiB?: number;
  diskTotal?: number;
  diskUsed?: number;
  diskFree?: number;
} = {}) {
  const {
    cpuLine = '100 0 50 850 0 0 0 0',
    load = '0.50',
    cores = 2,
    memTotalKiB = 2 * 1024 * 1024, // 2 GiB
    memAvailKiB = 1024 * 1024,     // 1 GiB
    diskTotal = 20_000_000_000,
    diskUsed = 6_000_000_000,
    diskFree = 14_000_000_000,
  } = opts;
  return [
    `CPU ${cpuLine}`,
    `LOAD ${load}`,
    `CORES ${cores}`,
    `MEM MemTotal ${memTotalKiB}`,
    `MEM MemAvailable ${memAvailKiB}`,
    `DISK ${diskTotal} ${diskUsed} ${diskFree}`,
  ].join('\n');
}

describe('parseServerMetrics & downsamplePoints', () => {
  it('считает ЦП по дельте /proc/stat, ОЗУ по MemAvailable и диск в байтах', () => {
    const first = parseServerMetrics(sampleStdout({ cpuLine: '100 0 50 850 0 0 0 0', load: '0.50', cores: 2 }));
    expect(first).not.toBeNull();
    // На первом замере без prevCpu используется fallback load_1m / cores (0.5 / 2 = 25%)
    expect(first!.snapshot.cpu_percent).toBe(25);
    expect(first!.snapshot.ram_percent).toBe(50);
    expect(first!.snapshot.ram_total).toBe(2 * 1024 * 1024 * 1024);
    expect(first!.snapshot.ram_free).toBe(1024 * 1024 * 1024);
    expect(first!.snapshot.ram_used).toBe(1024 * 1024 * 1024);
    expect(first!.snapshot.disk_percent).toBe(30);
    expect(first!.snapshot.disk_free).toBe(14_000_000_000);

    // Второй замер: +1000 тиков, из них +200 idle => 80% загрузка ЦП
    const second = parseServerMetrics(sampleStdout({ cpuLine: '700 0 250 1050 0 0 0 0' }), first!.cpuSample);
    expect(second!.snapshot.cpu_percent).toBe(80);
  });

  it('возвращает null на пустой или битый вывод', () => {
    expect(parseServerMetrics('')).toBeNull();
    expect(parseServerMetrics('CPU bad data\nDISK nan nan nan')).toBeNull();
  });

  it('прореживает длинную историю, сохраняя начало и конец', () => {
    const pts = Array.from({ length: 500 }, (_, i) => i);
    const sampled = downsamplePoints(pts, 120);
    expect(sampled).toHaveLength(120);
    expect(sampled[0]).toBe(0);
    expect(sampled[sampled.length - 1]).toBe(499);
  });
});

describe('ServerMetricsService: сбор, API и уведомления в Telegram', () => {
  it('собирает метрики при опросе ноды, отдаёт latest в /api/servers/:id и историю в /api/servers/:id/metrics', async () => {
    const server = await addServer('fra-metrics');
    db.prepare("UPDATE servers SET status = 'online' WHERE id = ?").run(server.id);

    let pollCount = 0;
    stubSsh(({ command }) => {
      if (command.includes('show') && command.includes('dump')) {
        return { stdout: 'server_priv\tserver_pub\t51820\toff\n' };
      }
      if (command.includes('/proc/stat')) {
        pollCount++;
        return {
          stdout: sampleStdout({
            cpuLine: pollCount === 1 ? '100 0 50 850 0 0 0 0' : '400 0 150 1450 0 0 0 0',
            memTotalKiB: 4 * 1024 * 1024,
            memAvailKiB: 3 * 1024 * 1024,
          }),
        };
      }
      return { stdout: '' };
    });

    await ProvisionService.fetchServerStats(server.id);
    await ProvisionService.fetchServerStats(server.id);

    const srvRes = await admin.api(`/api/servers/${server.id}`);
    expect(srvRes.status).toBe(200);
    expect(srvRes.body.metrics).toMatchObject({
      cpu_percent: 40,
      cpu_cores: 2,
      ram_percent: 25,
      disk_percent: 30,
    });

    const histRes = await admin.api(`/api/servers/${server.id}/metrics?range=1h`);
    expect(histRes.status).toBe(200);
    expect(histRes.body.range).toBe('1h');
    expect(histRes.body.points).toHaveLength(2);
    expect(histRes.body.latest.cpu_percent).toBe(40);

    const badRange = await admin.api(`/api/servers/${server.id}/metrics?range=999d`);
    expect(badRange.status).toBe(400);
  });

  it('API отдаёт зелёный/жёлтый/красный indicator независимо от lifecycle-статуса VPN', async () => {
    const server = await addServer('indicator-node');
    db.prepare("UPDATE servers SET monitor_status = 'online' WHERE id = ?").run(server.id);
    ServerMetricsService.record(server.id, server.name, {
      cpu_percent: 20,
      load_1m: 0.4,
      cpu_cores: 2,
      ram_total: 2_000_000_000,
      ram_used: 500_000_000,
      ram_free: 1_500_000_000,
      ram_percent: 25,
      disk_total: 20_000_000_000,
      disk_used: 18_200_000_000,
      disk_free: 1_800_000_000,
      disk_percent: 91,
    });

    let res = await admin.api(`/api/servers/${server.id}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'uninstalled', monitor_status: 'online', indicator: 'warn' });

    db.prepare("UPDATE servers SET monitor_status = 'offline' WHERE id = ?").run(server.id);
    res = await admin.api(`/api/servers/${server.id}`);
    expect(res.body.indicator).toBe('bad');

    db.prepare("UPDATE servers SET monitor_status = 'online' WHERE id = ?").run(server.id);
    db.prepare('UPDATE server_metrics SET disk_free = 5_000_000_000, disk_percent = 75 WHERE server_id = ?').run(server.id);
    res = await admin.api(`/api/servers/${server.id}`);
    expect(res.body.indicator).toBe('ok');
  });

  it('отправляет уведомление в Telegram при перегрузке с антиспамом и гистерезисом восстановления', async () => {
    const server = await addServer('alert-node');
    const deliverSpy = vi.spyOn(TelegramService, 'deliverEvent').mockResolvedValue();

    const base = {
      cpu_percent: 20,
      load_1m: 0.4,
      cpu_cores: 2,
      ram_total: 2_000_000_000,
      ram_used: 500_000_000,
      ram_free: 1_500_000_000,
      ram_percent: 25,
      disk_total: 20_000_000_000,
      disk_used: 18_600_000_000,
      disk_free: 1_400_000_000,
      disk_percent: 93,
    };

    // 1. Диск 93% -> предупреждение сразу
    ServerMetricsService.record(server.id, server.name, base, 1_000);
    expect(deliverSpy).toHaveBeenCalledTimes(1);
    expect(deliverSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({ level: 'warning', type: 'server.resource.disk' }),
    );

    // 2. Повторный замер диск 94% через минуту -> антиспам, дубль не уходит
    ServerMetricsService.record(server.id, server.name, { ...base, disk_percent: 94 }, 61_000);
    expect(deliverSpy).toHaveBeenCalledTimes(1);

    // 3. Диск опустился до 85% (зона гистерезиса 80–90%) -> восстановления ещё нет
    ServerMetricsService.record(server.id, server.name, { ...base, disk_percent: 85 }, 121_000);
    expect(deliverSpy).toHaveBeenCalledTimes(1);

    // 4. Диск опустился ниже 80% -> событие восстановления
    ServerMetricsService.record(server.id, server.name, { ...base, disk_percent: 72 }, 181_000);
    expect(deliverSpy).toHaveBeenCalledTimes(2);
    expect(deliverSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({ level: 'info', type: 'server.resource.disk.ok' }),
    );

    // 5. ЦП 95% один раз -> тревоги нет (сглаживание всплеска); второй раз подряд -> тревога
    ServerMetricsService.record(server.id, server.name, { ...base, disk_percent: 50, cpu_percent: 95 }, 241_000);
    expect(deliverSpy).toHaveBeenCalledTimes(2);
    ServerMetricsService.record(server.id, server.name, { ...base, disk_percent: 50, cpu_percent: 96 }, 301_000);
    expect(deliverSpy).toHaveBeenCalledTimes(3);
    expect(deliverSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({ level: 'warning', type: 'server.resource.cpu' }),
    );
  });
});
