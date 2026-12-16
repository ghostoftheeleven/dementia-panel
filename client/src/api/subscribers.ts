import type {
  DirectRouting,
  Subscriber,
  SubscriberLimitHistoryEntry,
  SubscriberTariff,
  SubscriberTariffInput,
  SubscriberWriteInput,
  SubscriptionServer,
  SubscriptionSettings,
} from '../types';
import { API_BASE, errorMessage, fetchWithAuth, json, request } from './client';

export const subscribersApi = {
  getSubscriberDiagnostics(id: number): Promise<{
    reasons: string[]; remaining: number | null;
    nodes: { id: number; name: string; status: string; needs_sync: number; needs_apply: number;
      synced_at: string | null; reason: string | null; bridge: string | null; direct: boolean }[];
  }> {
    return request(`${API_BASE}/subscribers/${id}/diagnostics`, {}, 'Не удалось загрузить диагностику');
  },
  // Subscribers
  getSubscribers(): Promise<Subscriber[]> {
    return request(`${API_BASE}/subscribers`, {}, 'Ошибка загрузки подписчиков');
  },

  createSubscriber(data: SubscriberWriteInput & { name: string; server_ids: number[] }): Promise<Subscriber> {
    return request(`${API_BASE}/subscribers`, { method: 'POST', ...json(data) }, 'Ошибка создания пользователя');
  },

  updateSubscriber(id: number, data: SubscriberWriteInput): Promise<Subscriber> {
    return request(`${API_BASE}/subscribers/${id}`, { method: 'PUT', ...json(data) }, 'Ошибка обновления пользователя');
  },

  getSubscriberTariffs(): Promise<SubscriberTariff[]> {
    return request(`${API_BASE}/subscribers/tariffs`, {}, 'Ошибка загрузки тарифов');
  },

  getTariffTrash(): Promise<(SubscriberTariff & { deleted_at: string })[]> {
    return request(`${API_BASE}/subscribers/tariffs/trash`, {}, 'Ошибка загрузки корзины');
  },

  restoreTariff(id: number, name: string): Promise<SubscriberTariff> {
    return request(`${API_BASE}/subscribers/tariffs/trash/${id}/restore`, { method: 'POST', ...json({ name }) }, 'Ошибка восстановления тарифа');
  },

  createSubscriberTariff(data: SubscriberTariffInput): Promise<SubscriberTariff> {
    return request(`${API_BASE}/subscribers/tariffs`, { method: 'POST', ...json(data) }, 'Ошибка создания тарифа');
  },

  updateSubscriberTariff(id: number, data: Partial<SubscriberTariffInput>): Promise<SubscriberTariff> {
    return request(`${API_BASE}/subscribers/tariffs/${id}`, { method: 'PUT', ...json(data) }, 'Ошибка обновления тарифа');
  },

  async deleteSubscriberTariff(id: number): Promise<void> {
    await request(`${API_BASE}/subscribers/tariffs/${id}`, { method: 'DELETE' }, 'Ошибка удаления тарифа');
  },

  bulkExtendSubscribers(data: {
    subscriber_ids: number[];
    days?: number;
    tariff_id?: number;
    reset_traffic?: boolean;
    unarchive?: boolean;
  }): Promise<{ updated: number; subscribers: Subscriber[] }> {
    return request(`${API_BASE}/subscribers/bulk-extend`, { method: 'POST', ...json(data) }, 'Ошибка массового продления');
  },

  getSubscriberHistory(id: number): Promise<SubscriberLimitHistoryEntry[]> {
    return request(`${API_BASE}/subscribers/${id}/history`, {}, 'Ошибка загрузки истории пользователя');
  },

  archiveSubscriber(id: number): Promise<Subscriber> {
    return request(`${API_BASE}/subscribers/${id}/archive`, { method: 'POST' }, 'Ошибка архивирования пользователя');
  },

  unarchiveSubscriber(id: number): Promise<Subscriber> {
    return request(`${API_BASE}/subscribers/${id}/unarchive`, { method: 'POST' }, 'Ошибка восстановления пользователя из архива');
  },

  async downloadSubscribersCsv(): Promise<void> {
    const res = await fetchWithAuth(`${API_BASE}/subscribers/export.csv`);
    if (!res.ok) throw new Error(await errorMessage(res, 'Ошибка выгрузки пользователей'));
    const url = URL.createObjectURL(await res.blob());
    const link = document.createElement('a');
    link.href = url;
    link.download = 'subscribers.csv';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  },

  async deleteSubscriber(id: number): Promise<void> {
    await request(`${API_BASE}/subscribers/${id}`, { method: 'DELETE' }, 'Ошибка удаления пользователя');
  },

  resetSubscriberToken(id: number): Promise<{ token: string }> {
    return request(`${API_BASE}/subscribers/${id}/reset-token`, { method: 'POST' }, 'Ошибка обновления токена');
  },

  resetSubscriberTraffic(id: number): Promise<Subscriber> {
    return request(`${API_BASE}/subscribers/${id}/reset-traffic`, { method: 'POST' }, 'Ошибка сброса трафика');
  },

  /**
   * Ссылка подписки: публичный адрес из настроек панели, иначе текущий origin
   */
  getSubscriptionUrl(token: string, publicUrl?: string | null): string {
    const origin = (publicUrl || window.location.origin).replace(/\/+$/, '');
    return `${origin}/sub/${token}`;
  },

  // Subscription appearance (Incy headers, server names)
  getSubscriptionSettings(): Promise<{ settings: SubscriptionSettings; servers: SubscriptionServer[]; direct: DirectRouting }> {
    return request(`${API_BASE}/subscription-settings`, {}, 'Ошибка загрузки настроек подписки');
  },

  updateSubscriptionSettings(data: {
    settings?: Partial<SubscriptionSettings>;
    servers?: { id: number; sub_name: string; sub_order: number }[];
    direct?: { enabled: boolean; awg: boolean; countries: string[]; domains: string; cidrs: string };
  }): Promise<{
    settings: SubscriptionSettings;
    servers: SubscriptionServer[];
    direct: DirectRouting;
    refresh?: { country: string; error: string | null }[];
  }> {
    return request(`${API_BASE}/subscription-settings`, { method: 'PUT', ...json(data) }, 'Ошибка сохранения настроек подписки');
  },

  /** Скачать сети выбранных стран заново */
  refreshDirectCountries(countries?: string[]): Promise<{ results: { country: string; error: string | null }[]; direct: DirectRouting }> {
    return request(`${API_BASE}/subscription-settings/direct/refresh`, { method: 'POST', ...json({ countries }) }, 'Ошибка обновления сетей стран');
  },
};
