import { API_BASE, json, request } from './client';

export type MonitoredHost = ({
  kind: 'local';
} | {
  kind: 'agent';
  serverIds: number[];
  intervalSeconds: number;
  desiredRevision: number;
  appliedRevision: number;
}) & {
  id: number;
  name: string;
  hostname: string;
  lastSeen: string;
  online: boolean;
  metrics: null | {
    version: string;
    arch: string;
    uptimeSeconds: number;
    memoryTotalBytes: number;
    memoryAvailableBytes: number;
    load1: number;
    diskTotalBytes: number;
    diskFreeBytes: number;
  };
};

export interface AgentInvitation {
  command: string;
  token: string;
  expiresAt: string;
}

const hosts = API_BASE + '/hosts';

export const hostsApi = {
  list: () => request<MonitoredHost[]>(hosts, {}, 'Не удалось получить данные мониторинга'),
  invite: (name: string, panelUrl: string) => request<AgentInvitation>(hosts + '/invitations',
    { method: 'POST', ...json({ name, panelUrl }) }, 'Не удалось создать приглашение'),
  setInterval: (id: number, intervalSeconds: number) => request<{ success: true }>(hosts + '/' + id,
    { method: 'PATCH', ...json({ intervalSeconds }) }, 'Не удалось изменить интервал отправки метрик'),
  link: (id: number, serverId: number, linked: boolean) => request<{ success: true }>(hosts + '/' + id + '/servers/' + serverId,
    { method: linked ? 'PUT' : 'DELETE' }, 'Не удалось изменить привязку сервера'),
  revoke: (id: number) => request<{ success: true }>(hosts + '/' + id, { method: 'DELETE' }, 'Не удалось отозвать доступ агента'),
};
