import {
  Activity,
  Clipboard,
  Gauge,
  Mail,
  ShieldCheck,
  Siren,
  Box,
  Database,
  Globe,
  Handshake,
  Monitor,
  Palette,
  Puzzle,
  RefreshCw,
  ScanSearch,
  Server as ServerIcon,
  Settings,
  Shield,
  Terminal,
  Users,
  Waypoints,
  Zap,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { CatalogPluginItem, Server } from '../types';

/** Встроенные разделы известны ядру; runtime-плагины могут объявлять собственные строковые id через registerMenu */
export type PluginSectionId = string;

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
    { id: 'bridges', label: 'Мосты', icon: Waypoints, guestAllowed: true },
    { id: 'partners', label: 'Партнёры', icon: Handshake, guestAllowed: true },
    { id: 'updates', label: 'Обновления образов', icon: RefreshCw, guestAllowed: false },
  ],
};

const DOCKER_DEFAULT_MENU: PluginMenuItem[] = [
  { id: 'instances', label: 'Серверы', icon: Box, guestAllowed: true },
];

const STRING_ICONS: Record<string, LucideIcon> = {
  activity: Activity,
  box: Box,
  database: Database,
  globe: Globe,
  handshake: Handshake,
  monitor: Monitor,
  palette: Palette,
  puzzle: Puzzle,
  'refresh-cw': RefreshCw,
  refreshcw: RefreshCw,
  'scan-search': ScanSearch,
  scansearch: ScanSearch,
  server: ServerIcon,
  settings: Settings,
  shield: Shield,
  terminal: Terminal,
  users: Users,
  waypoints: Waypoints,
  zap: Zap,
};

function iconFromString(name: string | undefined): LucideIcon {
  if (!name) return Puzzle;
  const key = name.trim().toLowerCase().replaceAll('_', '-');
  return STRING_ICONS[key] ?? STRING_ICONS[key.replaceAll('-', '')] ?? Puzzle;
}

function runtimeMenu(plugin: Pick<CatalogPluginItem, 'menu'>): PluginMenuItem[] {
  if (!Array.isArray(plugin.menu)) return [];
  return plugin.menu.slice(0, 12).flatMap((item) => {
    if (!item || typeof item.id !== 'string' || typeof item.label !== 'string' || !item.label.trim()) return [];
    return [{
      id: item.id,
      label: item.label.trim(),
      icon: iconFromString(item.icon),
      guestAllowed: item.guestAllowed === true,
    }];
  });
}

type PluginMenuSource = Pick<CatalogPluginItem, 'id' | 'kind' | 'category' | 'menu'>;

export function getPluginMenu(plugin: PluginMenuSource, readOnly = false): PluginMenuItem[] {
  const declaredRuntimeMenu = plugin.kind === 'runtime' ? runtimeMenu(plugin) : [];
  const items = BUILTIN_MENUS[plugin.id]
    ?? (declaredRuntimeMenu.length > 0
      ? declaredRuntimeMenu
      : plugin.kind === 'docker-service'
        ? DOCKER_DEFAULT_MENU
        : plugin.kind === 'runtime'
          ? [{ id: 'main' as const, label: 'Управление', icon: getPluginIcon(plugin), guestAllowed: true }]
          : []);
  return readOnly ? items.filter((item) => item.guestAllowed) : items;
}

export function defaultPluginSection(
  plugin: PluginMenuSource,
  readOnly = false,
): PluginSectionId | null {
  return getPluginMenu(plugin, readOnly)[0]?.id ?? null;
}

export function getPluginIcon(plugin: Pick<CatalogPluginItem, 'id' | 'kind' | 'category'>): LucideIcon {
  if (plugin.id === 'amneziawg') return Shield;
  if (plugin.id === 'vless-reality') return Zap;
  if (plugin.id === 'midnight-protocol') return ScanSearch;
  if (plugin.id === 'sirena') return Siren;
  if (plugin.id === 'stalwart-mail') return Mail;
  if (plugin.id === 'adguard-home') return ShieldCheck;
  if (plugin.id === 'librespeed') return Gauge;
  if (plugin.id === 'privatebin') return Clipboard;
  if (plugin.id === 'caddy-manager') return Globe;
  if (plugin.kind === 'docker-service') return Box;
  if (plugin.category === 'vpn') return Shield;
  if (plugin.category === 'service') return Monitor;
  if (plugin.category === 'network') return Waypoints;
  return Puzzle;
}

export function pluginSectionCount(id: PluginSectionId, pluginId: string, servers: Server[], subscribers: number, bridges: number) {
  if (id === 'subscribers') return subscribers || null;
  if (id === 'bridges') return bridges || null;
  if (id !== 'nodes') return null;
  return servers.filter(s => s.status !== 'uninstalled' && (s.protocol === 'vless') === (pluginId === 'vless-reality')).length || null;
}
