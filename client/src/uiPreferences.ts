import { CORE_TABS, type CoreTabId } from './navigation';

export interface NavigationPrefs { start: CoreTabId; shortcuts: CoreTabId[]; pinned: CoreTabId[] }
export const defaults: NavigationPrefs = { start: 'overview', shortcuts: ['overview', 'servers', 'operations'], pinned: [] };
const isTab = (value: unknown): value is CoreTabId => CORE_TABS.some(tab => tab.id === value);

function read(key: string) {
  try { return JSON.parse(localStorage.getItem(key) ?? 'null'); }
  catch { return null; }
}

export function navigationFor(owner: string): NavigationPrefs {
  const value = read('dementia.navigation.' + owner);
  const tabs = (items: unknown) => Array.isArray(items) ? [...new Set(items.filter(isTab))] : [];
  const shortcuts = tabs(value?.shortcuts);
  return {
    start: isTab(value?.start) ? value.start : defaults.start,
    shortcuts: shortcuts.length === 3 ? shortcuts : defaults.shortcuts,
    pinned: tabs(value?.pinned),
  };
}

// Только разрешённые поля текущего профиля. Не перечисляем произвольные ключи плагинов.
export function exportPreferences(owner: string) {
  const preferences: Record<string, string> = {};
  const add = (name: string, value: unknown) => { preferences[`dementia.${name}.${owner}`] = JSON.stringify(value); };
  add('navigation', navigationFor(owner));
  const favorites = read('dementia.favorites.' + owner);
  if (Array.isArray(favorites)) add('favorites', favorites.filter(Number.isSafeInteger));
  const blocks = read('dementia.dashboard.' + owner);
  const ids = ['traffic', 'attention', 'favorites', 'payments', 'backups', 'events', 'widgets'];
  if (Array.isArray(blocks)) add('dashboard', blocks.filter(b => ids.includes(b?.id))
    .map(b => ({ id: b.id, wide: b.wide === true, hidden: b.hidden === true })));
  const filters = read('dementia.filters.' + owner);
  if (Array.isArray(filters)) add('filters', filters.slice(0, 8).filter(p =>
    ['all', 'ok', 'attention', 'bad'].includes(p?.status) && ['name', 'status', 'cpu', 'disk'].includes(p.sort))
    .map(p => ({ status: p.status, sort: p.sort, favorites: p.favorites === true, tag: null })));
  return preferences;
}
