import { describe, expect, it } from 'vitest';
import type { Server } from './types';
import { fleetLoad, diskNearlyFull, serverIndicator, serverReachable } from './serverHealth';

const server = (patch: Partial<Server>): Server => ({
  id: 1,
  name: 'node',
  status: 'uninstalled',
  remote_panel_id: null,
  installing: false,
  metrics: null,
  ...patch,
} as Server);

const metrics = (disk_total: number | null, disk_free: number | null, disk_percent: number | null) =>
  ({ disk_total, disk_free, disk_percent }) as NonNullable<Server['metrics']>;

describe('serverIndicator', () => {
  it('зелёный у чистого сервера без VPN, если он стабильно отдаёт мониторинг', () => {
    const node = server({ monitor_status: 'online' });
    expect(serverIndicator(node)).toBe('ok');
    expect(serverReachable(node)).toBe(true);
  });

  it('жёлтый, когда свободно меньше 10% диска по точному отношению free/total', () => {
    expect(serverIndicator(server({ monitor_status: 'online', metrics: metrics(100, 9.99, 91) }))).toBe('warn');
    expect(serverIndicator(server({ monitor_status: 'online', metrics: metrics(100, 10, 90) }))).toBe('ok');
  });

  it('без точных байтов использует fallback disk_percent > 90', () => {
    expect(diskNearlyFull(metrics(0, null, 91))).toBe(true);
    expect(diskNearlyFull(metrics(0, null, 90))).toBe(false);
  });

  it('красный при потере связи важнее старых метрик диска', () => {
    const node = server({ status: 'offline', monitor_status: 'offline', metrics: metrics(100, 1, 99) });
    expect(serverIndicator(node)).toBe('bad');
    expect(serverReachable(node)).toBe(false);
  });

  it('ожидание первого опроса и установка не считаются потерей связи', () => {
    expect(serverIndicator(server({ monitor_status: 'pending' }))).toBe('idle');
    expect(serverIndicator(server({ status: 'installing', installing: true }))).toBe('installing');
  });
});

it('считает охват по каждой метрике, пропускает старые и недоступные, учитывает ноль', () => {
  const point = (recorded_at: string, cpu_percent: number, ram_percent: number | null, indicator: Server['indicator'] = 'ok') =>
    server({ indicator, metrics: { recorded_at, cpu_percent, ram_percent } as Server['metrics'] });
  const result = fleetLoad([
    point('2026-12-17 11:55:00', 0, null),
    point('2026-12-17 12:00:00', 60, 30),
    point('2026-12-17 11:54:59', 100, 100),
    point('2026-12-17 12:00:00', 100, 100, 'bad'),
  ], Date.parse('2026-12-17T12:00:00Z'));
  expect(result).toEqual({ online: 3, disk: null, diskCount: 0, cpu: 30, ram: 30, cpuCount: 2, ramCount: 1 });
});

it('кольцо диска учитывает только свежие доступные замеры, включая ноль', () => {
  const result = fleetLoad([
    server({ indicator: 'ok', metrics: { disk_percent: 0 } as Server['metrics'] }),
    server({ indicator: 'warn', metrics: { disk_percent: 92 } as Server['metrics'] }),
    server({ indicator: 'bad', metrics: { disk_percent: 66 } as Server['metrics'] }),
  ]);
  expect(result).toMatchObject({ disk: 46, diskCount: 2 });
});
