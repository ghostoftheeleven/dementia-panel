import { API_BASE, json, request } from './client';
import type { UptimeMonitor, UptimeMonitorInput, UptimeSettings } from '../types';

export const uptimeApi = {
  getUptime: () =>
    request<{ monitors: UptimeMonitor[]; settings: UptimeSettings }>(
      `${API_BASE}/uptime`,
      {},
      'Ошибка загрузки мониторинга',
    ),
  createUptimeMonitor: (data: UptimeMonitorInput) =>
    request<UptimeMonitor>(`${API_BASE}/uptime`, { method: 'POST', ...json(data) }, 'Ошибка создания проверки'),
  updateUptimeMonitor: (id: number, data: Partial<UptimeMonitorInput>) =>
    request<UptimeMonitor>(`${API_BASE}/uptime/${id}`, { method: 'PUT', ...json(data) }, 'Ошибка обновления проверки'),
  deleteUptimeMonitor: (id: number) =>
    request<{ success: boolean }>(`${API_BASE}/uptime/${id}`, { method: 'DELETE' }, 'Ошибка удаления проверки'),
  checkUptimeMonitor: (id: number) =>
    request<UptimeMonitor>(`${API_BASE}/uptime/${id}/check`, { method: 'POST' }, 'Ошибка выполнения проверки'),
  saveUptimeSettings: (data: Partial<UptimeSettings>) =>
    request<UptimeSettings>(`${API_BASE}/uptime/settings`, { method: 'PUT', ...json(data) }, 'Ошибка сохранения настроек мониторинга'),
};
