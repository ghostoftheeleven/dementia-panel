import type { CatalogPluginItem, PluginRepoInfo, PluginWidgetsResponse, PluginsOverview, ServerPluginInstanceInfo } from '../types';
import { API_BASE, json, request } from './client';

export const pluginsApi = {
  checkPluginRequirements(target: string): Promise<{id: string; version: string; minimum?: string; sdk?: number; current_sdk?: number; meets_minimum: boolean | null}[]> {
    return request(`${API_BASE}/plugins/compatibility?target=${encodeURIComponent(target)}`, {}, 'Не удалось проверить требования плагинов');
  },
  getPlugins(): Promise<PluginsOverview> {
    return request(`${API_BASE}/plugins`, {}, 'Ошибка загрузки каталога плагинов');
  },

  getPlugin(id: string): Promise<CatalogPluginItem> {
    return request(`${API_BASE}/plugins/${encodeURIComponent(id)}`, {}, 'Ошибка загрузки плагина');
  },

  getPluginWidgets(): Promise<PluginWidgetsResponse> {
    return request(`${API_BASE}/plugins/widgets`, {}, 'Ошибка загрузки сводок плагинов');
  },

  installPlugin(id: string): Promise<CatalogPluginItem> {
    return request(`${API_BASE}/plugins/${encodeURIComponent(id)}/install`, { method: 'POST' }, 'Ошибка установки плагина');
  },

  async uninstallPlugin(id: string): Promise<void> {
    await request(`${API_BASE}/plugins/${encodeURIComponent(id)}`, { method: 'DELETE' }, 'Ошибка отключения плагина');
  },

  getPluginHistory(id: string): Promise<Array<{ id: number; plugin_id: string; version: string; sdk_version: number | null; recorded_at: string }>> {
    return request(`${API_BASE}/plugins/${encodeURIComponent(id)}/history`, {}, 'Не удалось загрузить историю плагина');
  },

  rollbackPlugin(id: string, version: string): Promise<unknown> {
    return request(
      `${API_BASE}/plugins/${encodeURIComponent(id)}/rollback`,
      { method: 'POST', ...json({ version }) },
      'Не удалось откатить плагин',
    );
  },

  addPluginRepo(url: string): Promise<PluginRepoInfo> {
    return request(`${API_BASE}/plugins/repos`, { method: 'POST', ...json({ url }) }, 'Не удалось добавить репозиторий плагинов');
  },

  syncPluginRepo(repoId: string): Promise<PluginRepoInfo> {
    return request(`${API_BASE}/plugins/repos/${encodeURIComponent(repoId)}/sync`, { method: 'POST' }, 'Не удалось обновить репозиторий плагинов');
  },

  async deletePluginRepo(repoId: string): Promise<void> {
    await request(`${API_BASE}/plugins/repos/${encodeURIComponent(repoId)}`, { method: 'DELETE' }, 'Не удалось удалить репозиторий');
  },

  // Декларативные Docker-плагины на конкретной ноде
  getServerPlugins(serverId: number): Promise<ServerPluginInstanceInfo[]> {
    return request(`${API_BASE}/servers/${serverId}/plugins`, {}, 'Ошибка загрузки плагинов сервера');
  },

  installServerPlugin(serverId: number, pluginId: string, inputs?: Record<string, string | number | boolean>): Promise<ServerPluginInstanceInfo> {
    return request(
      `${API_BASE}/servers/${serverId}/plugins/${encodeURIComponent(pluginId)}`,
      { method: 'POST', ...(inputs ? json({ inputs }) : {}) },
      'Не удалось установить плагин на сервер',
    );
  },

  restartServerPlugin(serverId: number, pluginId: string): Promise<ServerPluginInstanceInfo> {
    return request(
      `${API_BASE}/servers/${serverId}/plugins/${encodeURIComponent(pluginId)}/restart`,
      { method: 'POST' },
      'Не удалось перезапустить плагин',
    );
  },

  updateServerPlugin(serverId: number, pluginId: string): Promise<ServerPluginInstanceInfo> {
    return request(
      `${API_BASE}/servers/${serverId}/plugins/${encodeURIComponent(pluginId)}/update`,
      { method: 'POST' },
      'Не удалось обновить образ плагина',
    );
  },

  getServerPluginLogs(serverId: number, pluginId: string, tail = 100): Promise<{ logs: string }> {
    return request(
      `${API_BASE}/servers/${serverId}/plugins/${encodeURIComponent(pluginId)}/logs?tail=${encodeURIComponent(String(tail))}`,
      {},
      'Не удалось получить логи плагина',
    );
  },

  checkServerPlugin(serverId: number, pluginId: string): Promise<ServerPluginInstanceInfo> {
    return request(
      `${API_BASE}/servers/${serverId}/plugins/${encodeURIComponent(pluginId)}/check`,
      { method: 'POST' },
      'Не удалось проверить статус плагина',
    );
  },

  async removeServerPlugin(serverId: number, pluginId: string): Promise<void> {
    await request(
      `${API_BASE}/servers/${serverId}/plugins/${encodeURIComponent(pluginId)}`,
      { method: 'DELETE' },
      'Не удалось удалить плагин с сервера',
    );
  },
};
