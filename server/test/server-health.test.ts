import { describe, expect, it } from 'vitest';
import { diskNearlyFull, serverIndicator } from '../src/utils/server-health.js';

const metrics = (disk_total: number | null, disk_free: number | null, disk_percent: number | null) => ({ disk_total, disk_free, disk_percent });

describe('serverIndicator', () => {
  it('зелёный не зависит от того, установлен ли VPN: важен успешный базовый мониторинг хоста', () => {
    expect(serverIndicator({ status: 'uninstalled', remote_panel_id: null, monitor_status: 'online' }, metrics(100, 50, 50))).toBe('ok');
    expect(serverIndicator({ status: 'online', remote_panel_id: null, monitor_status: 'online' }, metrics(100, 50, 50))).toBe('ok');
  });

  it('жёлтый при меньше чем 10% свободного места по точному отношению free/total', () => {
    expect(serverIndicator({ status: 'uninstalled', remote_panel_id: null, monitor_status: 'online' }, metrics(100, 9.99, 91))).toBe('warn');
    expect(serverIndicator({ status: 'uninstalled', remote_panel_id: null, monitor_status: 'online' }, metrics(100, 10, 90))).toBe('ok');
  });

  it('если точных байтов нет, использует округлённый disk_percent > 90', () => {
    expect(diskNearlyFull(metrics(0, null, 91))).toBe(true);
    expect(diskNearlyFull(metrics(0, null, 90))).toBe(false);
    expect(diskNearlyFull(metrics(null, null, 95))).toBe(true);
  });

  it('потеря связи важнее старых метрик диска', () => {
    expect(serverIndicator({ status: 'offline', remote_panel_id: null, monitor_status: 'offline' }, metrics(100, 1, 99))).toBe('bad');
    expect(serverIndicator({ status: 'error', remote_panel_id: null, monitor_status: 'error' }, metrics(100, 1, 99))).toBe('bad');
  });

  it('установка и ожидание первого опроса не выглядят потерей связи', () => {
    expect(serverIndicator({ status: 'installing', remote_panel_id: null, monitor_status: 'pending' }, null)).toBe('installing');
    expect(serverIndicator({ status: 'uninstalled', remote_panel_id: null, monitor_status: 'pending' }, null)).toBe('idle');
  });
});
