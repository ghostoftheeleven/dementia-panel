import {
  Box,
  Handshake,
  Monitor,
  Palette,
  Puzzle,
  RefreshCw,
  ScanSearch,
  Server as ServerIcon,
  Shield,
  Users,
  Waypoints,
  Zap,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { CatalogPluginItem } from '../types';

export type PluginSectionId =
  | 'subscribers'
  | 'subscription'
  | 'bridges'
  | 'partners'
  | 'updates'
  | 'nodes'
  | 'instances'
  | 'main';

export interface PluginMenuItem {
  id: PluginSectionId;
  label: string;
  icon: LucideIcon;
  guestAllowed: boolean;
}

const BUILTIN_MENUS: Record<string, PluginMenuItem[]> = {
  amneziawg: [
    { id: 'nodes', label: 'Ноды AmneziaWG', icon: ServerIcon, guestAllowed: true },
    { id: 'subscribers', label: 'Пользователи и подписки', icon: Users, guestAllowed: true },
    { id: 'subscription', label: 'Оформление подписки', icon: Palette, guestAllowed: false },
    { id: 'bridges', label: 'Мосты', icon: Waypoints, guestAllowed: true },
    { id: 'partners', label: 'Партнёры', icon: Handshake, guestAllowed: true },
    { id: 'updates', label: 'Обновления образов', icon: RefreshCw, guestAllowed: false },
  ],
  'vless-reality': [
    { id: 'nodes', label: 'Ноды VLESS', icon: ServerIcon, guestAllowed: true },
    { id: 'subscribers', label: 'Пользователи и подписки', icon: Users, guestAllowed: true },
    { id: 'subscription', label: 'Оформление подписки', icon: Palette, guestAllowed: false },
  ],
};

const DOCKER_DEFAULT_MENU: PluginMenuItem[] = [
  { id: 'instances', label: 'Серверы', icon: Box, guestAllowed: true },
];

export function getPluginMenu(plugin: Pick<CatalogPluginItem, 'id' | 'kind' | 'category'>, readOnly = false): PluginMenuItem[] {
  const items = BUILTIN_MENUS[plugin.id]
    ?? (plugin.kind === 'docker-service'
      ? DOCKER_DEFAULT_MENU
      : plugin.kind === 'runtime'
        ? [{ id: 'main' as const, label: 'Управление', icon: getPluginIcon(plugin), guestAllowed: true }]
        : []);
  return readOnly ? items.filter((item) => item.guestAllowed) : items;
}

export function defaultPluginSection(
  plugin: Pick<CatalogPluginItem, 'id' | 'kind' | 'category'>,
  readOnly = false,
): PluginSectionId | null {
  return getPluginMenu(plugin, readOnly)[0]?.id ?? null;
}

export function getPluginIcon(plugin: Pick<CatalogPluginItem, 'id' | 'kind' | 'category'>): LucideIcon {
  if (plugin.id === 'amneziawg') return Shield;
  if (plugin.id === 'vless-reality') return Zap;
  if (plugin.id === 'midnight-protocol') return ScanSearch;
  if (plugin.kind === 'docker-service') return Box;
  if (plugin.category === 'vpn') return Shield;
  if (plugin.category === 'service') return Monitor;
  if (plugin.category === 'network') return Waypoints;
  return Puzzle;
}
