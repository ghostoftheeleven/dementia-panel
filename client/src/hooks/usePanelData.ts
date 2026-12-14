import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { useLiveUpdates } from '../live';
import type { AdminUser, Bridge, CatalogPluginItem, Client, MigrationStatus, Server, Subscriber } from '../types';

interface UsePanelDataOptions {
  user: AdminUser | null;
  isGuest: boolean;
  initialSelectedServerId?: number | null;
}

export type PanelDataResource = 'servers' | 'subscribers' | 'bridges' | 'settings' | 'migration' | 'panelIp' | 'plugins' | 'clients';
export type PanelDataResourceErrors = Partial<Record<PanelDataResource, string>>;

type SettledRead<T> = { ok: true; value: T } | { ok: false; error: unknown } | null;

async function settleRead<T>(read: (() => Promise<T>) | null): Promise<SettledRead<T>> {
  if (!read) return null;
  try {
    return { ok: true, value: await read() };
  } catch (error) {
    return { ok: false, error };
  }
}

function errorText(error: unknown): string {
  return error instanceof Error && error.message ? error.message : 'Неизвестная ошибка загрузки';
}

export function usePanelData({ user, isGuest, initialSelectedServerId = null }: UsePanelDataOptions) {
  const [servers, setServers] = useState<Server[]>([]);
  const [selectedServerId, setSelectedServerId] = useState<number | null>(initialSelectedServerId);
  const [clients, setClients] = useState<Client[]>([]);
  const [subscribers, setSubscribers] = useState<Subscriber[]>([]);
  const [bridges, setBridges] = useState<Bridge[]>([]);
  const [installedPlugins, setInstalledPlugins] = useState<string[]>([]);
  const [catalogPlugins, setCatalogPlugins] = useState<CatalogPluginItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [offline, setOffline] = useState(false);
  const [resourceErrors, setResourceErrors] = useState<PanelDataResourceErrors>({});
  const [publicUrl, setPublicUrl] = useState<string | null>(null);
  // База ссылок подписок: резервный домен (через мосты), если включён, иначе публичный адрес панели
  const [subscriptionUrl, setSubscriptionUrl] = useState<string | null>(null);
  const subscriptionBase = subscriptionUrl || publicUrl;
  // Обнаруженная смена IP панели (PanelAddressService): домен и мосты ведут на старый адрес, пока его не обновят
  const [panelIpChange, setPanelIpChange] = useState<{ known: string | null; detected: string | null } | null>(null);
  // Номер последнего запроса клиентов: ответ для ранее выбранного сервера отбрасывается
  const clientsRequestRef = useRef(0);
  const identityEpochRef = useRef(0);
  const dataInFlightRef = useRef(false);
  const pendingRefreshRef = useRef<{ full: boolean; scopes: Set<string> } | null>(null);
  const [migrationState, setMigrationState] = useState<MigrationStatus['state']>('idle');

  const loadData = async (scopes?: Set<string>) => {
    if (!user) return;
    if (dataInFlightRef.current) {
      const pending = pendingRefreshRef.current ?? { full: false, scopes: new Set<string>() };
      if (!scopes) {
        pending.full = true;
      } else if (!pending.full) {
        for (const s of scopes) pending.scopes.add(s);
      }
      pendingRefreshRef.current = pending;
      return;
    }
    dataInFlightRef.current = true;
    const epoch = identityEpochRef.current;
    try {
      const needFull = !scopes || scopes.has('other');
      const needServers = needFull || scopes.has('servers') || scopes.has('clients') || scopes.has('bridges');
      const needSubscribers = needFull || scopes.has('subscribers') || scopes.has('clients');
      const needBridges = needFull || scopes.has('bridges');
      const needSettings = needFull || scopes.has('settings') || scopes.has('security');
      const needMigration = !isGuest && user.role !== 'operator' && (needFull || scopes.has('migration'));
      const needPanelIp = !isGuest && user.role !== 'operator' && (needFull || scopes.has('security'));

      const [serversResult, subscribersResult, bridgesResult, settingsResult, migrationResult, panelIpResult, pluginsResult] = await Promise.all([
        settleRead(needServers ? () => api.getServers() : null),
        settleRead(needSubscribers ? () => api.getSubscribers() : null),
        settleRead(needBridges ? () => api.getBridges() : null),
        settleRead(needSettings ? () => api.getSettings() : null),
        settleRead(needMigration ? () => api.getMigrationStatus() : null),
        settleRead(needPanelIp ? () => api.getPanelIp() : null),
        settleRead(needFull || scopes?.has('plugins') ? () => api.getPlugins() : null),
      ]);
      if (epoch !== identityEpochRef.current) return;

      const successfulResources = new Set<PanelDataResource>();
      const failedResources = new Map<PanelDataResource, string>();
      let requestedResources = 0;
      const readValue = <T,>(resource: PanelDataResource, result: SettledRead<T>): T | null => {
        if (result === null) return null;
        requestedResources += 1;
        if (result.ok) {
          successfulResources.add(resource);
          return result.value;
        }
        failedResources.set(resource, errorText(result.error));
        return null;
      };

      const serversData = readValue('servers', serversResult);
      const subscribersData = readValue('subscribers', subscribersResult);
      const bridgesData = readValue('bridges', bridgesResult);
      const settings = readValue('settings', settingsResult);
      const migration = readValue('migration', migrationResult);
      const panelIp = readValue('panelIp', panelIpResult);
      const pluginsData = readValue('plugins', pluginsResult);

      if (pluginsData) {
        setInstalledPlugins(pluginsData.installed_ids);
        setCatalogPlugins(pluginsData.catalog);
      }
      if (migration) setMigrationState(migration.state);
      if (panelIp) setPanelIpChange(panelIp.changed ? { known: panelIp.known, detected: panelIp.detected } : null);
      if (serversData) {
        setServers(serversData);
        setSelectedServerId((current) =>
          current !== null && serversData.some((s) => s.id === current) ? current : null
        );
      }
      if (subscribersData) setSubscribers(subscribersData);
      if (bridgesData) setBridges(bridgesData);
      if (settings) {
        setPublicUrl(settings.public_url || null);
        setSubscriptionUrl(settings.subscription_url || null);
      }

      if (requestedResources > 0) {
        setResourceErrors((current) => {
          const next = { ...current };
          let changed = false;
          for (const resource of successfulResources) {
            if (resource in next) {
              delete next[resource];
              changed = true;
            }
          }
          for (const [resource, message] of failedResources) {
            if (next[resource] !== message) {
              next[resource] = message;
              changed = true;
            }
          }
          return changed ? next : current;
        });
      }
      if (failedResources.size > 0) {
        console.error('Ошибка частичной загрузки данных:', Object.fromEntries(failedResources));
      }
      if (successfulResources.size > 0) {
        setOffline(false);
      } else if (needFull && requestedResources > 0) {
        setOffline(true);
      }
    } catch (err) {
      if (epoch === identityEpochRef.current) {
        console.error('Ошибка загрузки данных:', err);
        setOffline(true);
      }
    } finally {
      if (epoch === identityEpochRef.current) {
        dataInFlightRef.current = false;
        setLoading(false);
        const pending = pendingRefreshRef.current;
        if (pending) {
          pendingRefreshRef.current = null;
          void loadersRef.current.loadData(pending.full ? undefined : pending.scopes);
        }
      }
    }
  };

  const loadClients = async (serverId: number) => {
    const requestId = ++clientsRequestRef.current;
    const epoch = identityEpochRef.current;
    const currentRequest = () => requestId === clientsRequestRef.current && epoch === identityEpochRef.current;
    try {
      const data = await api.getClients(serverId);
      if (!currentRequest()) return;
      setClients(data);
      setResourceErrors((current) => {
        if (!current.clients) return current;
        const next = { ...current };
        delete next.clients;
        return next;
      });
    } catch (err) {
      if (!currentRequest()) return;
      console.error('Ошибка загрузки клиентов:', err);
      const message = errorText(err);
      setResourceErrors((current) => current.clients === message ? current : { ...current, clients: message });
    }
  };

  // Выход из учётной записи, 401 или смена пользователя/роли: все данные прежней сессии стираются сразу,
  // чтобы следующий пользователь в той же вкладке никогда их не увидел даже на один кадр.
  const identity = user ? `${user.id}:${user.role}` : null;
  const prevIdentityRef = useRef<string | null>(identity);
  const hadSessionIdentityRef = useRef(Boolean(identity));
  useEffect(() => {
    if (prevIdentityRef.current === identity) return;
    const hadSessionIdentity = hadSessionIdentityRef.current;
    if (identity) hadSessionIdentityRef.current = true;
    prevIdentityRef.current = identity;
    if (!hadSessionIdentity) return;
    identityEpochRef.current += 1;
    clientsRequestRef.current += 1;
    pendingRefreshRef.current = null;
    dataInFlightRef.current = false;
    setServers([]);
    setSelectedServerId(null);
    setClients([]);
    setSubscribers([]);
    setBridges([]);
    setInstalledPlugins([]);
    setCatalogPlugins([]);
    setPublicUrl(null);
    setSubscriptionUrl(null);
    setPanelIpChange(null);
    setMigrationState('idle');
    setLoading(true);
    setOffline(false);
    setResourceErrors({});
  }, [identity]);

  const loadersRef = useRef({ loadData, loadClients });
  useEffect(() => {
    loadersRef.current = { loadData, loadClients };
  });

  useEffect(() => {
    if (user) {
      loadersRef.current.loadData();
    }
  }, [user]);

  useEffect(() => {
    if (selectedServerId !== null && user) {
      loadersRef.current.loadClients(selectedServerId);
    }
  }, [selectedServerId, user]);

  // Живые обновления по WebSocket (гостю сокет не нужен: он опрашивает API); при обрыве работает прежний опрос
  const refresh = (scopes?: string[]) => {
    if (document.hidden) return;
    const scopeSet = scopes?.length ? new Set(scopes) : undefined;
    loadersRef.current.loadData(scopeSet);
    const needClients = !scopeSet || scopeSet.has('clients') || scopeSet.has('servers') || scopeSet.has('subscribers') || scopeSet.has('other');
    if (selectedServerId !== null && needClients) loadersRef.current.loadClients(selectedServerId);
  };
  const live = useLiveUpdates(Boolean(user) && !isGuest, refresh);

  // Вернулась сеть (телефон вышел из метро или проснулся) — не ждём очередного опроса
  const refreshRef = useRef(refresh);
  useEffect(() => {
    refreshRef.current = refresh;
  });
  useEffect(() => {
    if (!user) return;
    const onOnline = () => refreshRef.current();
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [user]);

  // Периодический опрос: раз в 15 секунд, а пока сокет жив — лишь как страховка раз в минуту
  useEffect(() => {
    if (!user) return;
    const interval = setInterval(() => {
      if (document.hidden) return;
      loadersRef.current.loadData();
      if (selectedServerId !== null) {
        loadersRef.current.loadClients(selectedServerId);
      }
    }, live ? 60000 : 15000);
    return () => clearInterval(interval);
  }, [selectedServerId, user, live]);

  return {
    servers,
    setServers,
    selectedServerId,
    setSelectedServerId,
    clients,
    setClients,
    subscribers,
    setSubscribers,
    bridges,
    installedPlugins,
    catalogPlugins,
    loading,
    offline,
    resourceErrors,
    publicUrl,
    setPublicUrl,
    subscriptionUrl,
    setSubscriptionUrl,
    subscriptionBase,
    panelIpChange,
    migrationState,
    live,
    loadData,
    refresh,
  };
}
