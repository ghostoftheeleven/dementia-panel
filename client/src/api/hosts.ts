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

export type AgentAction = 'status' | 'start' | 'stop' | 'restart';

export interface AgentService {
  serverId: number;
  pluginId: string;
  container: string;
  name: string;
}

export interface AgentJob {
  id: string;
  serverId: number;
  pluginId: string;
  target: string;
  action: AgentAction;
  state: 'queued' | 'running' | 'succeeded' | 'failed' | 'unknown' | 'cancelled' | 'expired';
  result: 'running' | 'stopped' | 'failed' | 'denied' | 'unknown' | null;
  createdAt: number;
  expiresAt: number;
}

export interface AgentManagement {
  connected: boolean;
  helper: boolean;
  services: AgentService[];
  jobs: AgentJob[];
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
  management: (id: number) => request<AgentManagement>(hosts + '/' + id + '/management', {}, 'Не удалось получить задания агента'),
  helper: (id: number, panelUrl: string) => request<{ command: string }>(hosts + '/' + id + '/helper',
    { method: 'POST', ...json({ panelUrl }) }, 'Не удалось получить команду установки'),
  enqueue: (id: number, { serverId, pluginId, container }: AgentService, action: AgentAction) =>
    request<unknown>(hosts + '/' + id + '/jobs', { method: 'POST', ...json({ serverId, pluginId, container, action }) },
      'Не удалось отправить задание'),
  revoke: (id: number) => request<{ success: true }>(hosts + '/' + id, { method: 'DELETE' }, 'Не удалось отозвать доступ агента'),
};
