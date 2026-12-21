import { statfsSync } from 'node:fs';
import os from 'node:os';
import { panelEnv } from '../utils/env.js';
import { PANEL_VERSION } from './version.service.js';

// ID 0 существует только в представлении. Перенос БД на другую машину не
// переносит с ней локальную идентичность и не меняет привязки VPN.
export function getLocalHost() {
  if (process.platform !== 'linux' || panelEnv('PANEL_ONLY') === '1') return null;
  let metrics = null;
  try {
    const disk = statfsSync('/');
    metrics = {
      version: PANEL_VERSION, arch: os.arch() === 'x64' ? 'amd64' : os.arch(),
      uptimeSeconds: Math.floor(os.uptime()), memoryTotalBytes: os.totalmem(),
      memoryAvailableBytes: os.freemem(), load1: os.loadavg()[0],
      diskTotalBytes: disk.blocks * disk.bsize, diskFreeBytes: disk.bavail * disk.bsize,
    };
  } catch {
    // Недоступность статистики ФС не должна закрывать список остальных машин.
  }
  return {
    id: 0, name: 'Сервер панели', kind: 'local' as const, hostname: os.hostname(),
    online: true, lastSeen: new Date().toISOString(), metrics,
  };
}
