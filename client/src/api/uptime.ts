import { API_BASE, json, request } from './client';
import type {
  StatusAnnouncement,
  StatusAnnouncementInput,
  UptimeIncidentTimelineEntry,
  UptimeIncidentsPage,
  UptimeMonitor,
  UptimeMonitorInput,
  UptimeSettings,
} from '../types';

export type MonitorRevision = { id: number; monitor_id: number; name: string; actor: string; removed: number; fields: string; created_at: string };

export const uptimeApi = {
  getMonitorRevisions: (trash: boolean) => request<MonitorRevision[]>(`${API_BASE}/uptime/revisions?trash=${trash ? 1 : 0}`, {}, 'Не удалось загрузить версии'),
  restoreMonitor: (id: number) => request<UptimeMonitor>(`${API_BASE}/uptime/revisions/${id}/restore`, { method: 'POST' }, 'Не удалось восстановить проверку'),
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
  scheduleUptimeMaintenance: (id: number, data: { start?: string; minutes: number }) =>
    request<UptimeMonitor>(`${API_BASE}/uptime/${id}/maintenance`, { method: 'PUT', ...json(data) }, 'Ошибка планирования обслуживания'),
  cancelUptimeMaintenance: (id: number) =>
    request<UptimeMonitor>(`${API_BASE}/uptime/${id}/maintenance`, { method: 'DELETE' }, 'Ошибка отмены обслуживания'),
  getUptimeIncidents: ({ offset = 0, openOnly = true }: { offset?: number; openOnly?: boolean } = {}) => {
    const params = new URLSearchParams({ offset: String(offset) });
    if (openOnly) params.set('open', '1');
    return request<UptimeIncidentsPage>(`${API_BASE}/uptime/incidents?${params.toString()}`, {}, 'Ошибка загрузки инцидентов');
  },
  getUptimeIncidentTimeline: (id: number) =>
    request<UptimeIncidentTimelineEntry[]>(`${API_BASE}/uptime/incidents/${id}`, {}, 'Ошибка загрузки хронологии инцидента'),
  getStatusAnnouncements: () =>
    request<StatusAnnouncement[]>(`${API_BASE}/uptime/announcements`, {}, 'Ошибка загрузки объявлений'),
  createStatusAnnouncement: (data: StatusAnnouncementInput) =>
    request<StatusAnnouncement>(`${API_BASE}/uptime/announcements`, { method: 'POST', ...json(data) }, 'Ошибка создания объявления'),
  updateStatusAnnouncement: (id: number, data: Partial<StatusAnnouncementInput>) =>
    request<StatusAnnouncement>(`${API_BASE}/uptime/announcements/${id}`, { method: 'PATCH', ...json(data) }, 'Ошибка обновления объявления'),
  deleteStatusAnnouncement: (id: number) =>
    request<{ ok: boolean }>(`${API_BASE}/uptime/announcements/${id}`, { method: 'DELETE' }, 'Ошибка удаления объявления'),
};
