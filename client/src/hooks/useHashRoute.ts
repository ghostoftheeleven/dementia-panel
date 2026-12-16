import { useEffect, useRef } from 'react';
import type { AppTab } from '../navigation';
import type { PluginSectionId } from '../plugins/menu';
import { hashForRoute, parseHashRoute, type AppRouteState } from '../routing';

interface HashRouteActions {
  setActiveTab: (tab: AppTab) => void;
  setSelectedServerId: (id: number | null) => void;
  setActivePluginId: (id: string | null) => void;
  setActivePluginSection: (section: PluginSectionId | null) => void;
  setCatalogFocusPluginId: (id: string | null) => void;
  resetClients: () => void;
}

/**
 * Двусторонняя синхронизация состояния раздела с location.hash.
 * Hash не уходит на сервер: в адрес попадают только раздел, числовой id ноды и публичные id плагина/подвкладки.
 */
export function useHashRoute(state: AppRouteState, actions: HashRouteActions): void {
  const {
    activeTab,
    selectedServerId,
    activePluginId,
    activePluginSection,
    catalogFocusPluginId,
  } = state;
  const actionsRef = useRef(actions);
  const initialState = useRef(state);
  const selectedServerRef = useRef(selectedServerId);
  const skipFirstWriteRef = useRef(true);

  useEffect(() => {
    actionsRef.current = actions;
  });

  useEffect(() => {
    selectedServerRef.current = selectedServerId;
  }, [selectedServerId]);

  useEffect(() => {
    const applyHashRoute = () => {
      const route = parseHashRoute(window.location.hash);
      if (selectedServerRef.current !== route.selectedServerId) {
        actionsRef.current.resetClients();
      }
      selectedServerRef.current = route.selectedServerId;
      actionsRef.current.setActiveTab(route.activeTab);
      actionsRef.current.setSelectedServerId(route.selectedServerId);
      actionsRef.current.setActivePluginId(route.activePluginId);
      actionsRef.current.setActivePluginSection(route.activePluginSection);
      actionsRef.current.setCatalogFocusPluginId(route.catalogFocusPluginId);

      // Неканоничный или повреждённый hash исправляем без добавления лишней записи в историю.
      const canonical = hashForRoute(route);
      if (window.location.hash !== canonical) {
        window.history.replaceState(null, '', canonical);
      }
    };

    if (window.location.hash) applyHashRoute();
    else window.history.replaceState(null, '', hashForRoute(initialState.current));
    window.addEventListener('hashchange', applyHashRoute);
    return () => window.removeEventListener('hashchange', applyHashRoute);
  }, []);

  useEffect(() => {
    // Первый прогон уже выполнен слушателем выше: пропускаем его, чтобы не перезаписать deep link
    // состоянием, которое React ещё не успел обновить после начального применения hash.
    if (skipFirstWriteRef.current) {
      skipFirstWriteRef.current = false;
      return;
    }
    const target = hashForRoute({
      activeTab,
      selectedServerId,
      activePluginId,
      activePluginSection,
      catalogFocusPluginId,
    });
    if (window.location.hash === target) return;
    window.location.hash = target;
  }, [
    activeTab,
    selectedServerId,
    activePluginId,
    activePluginSection,
    catalogFocusPluginId,
  ]);
}
