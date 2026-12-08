import { describe, expect, it } from 'vitest';
import type { Server } from './types';
import { diskNearlyFull, serverIndicator, serverReachable } from './serverHealth';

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
