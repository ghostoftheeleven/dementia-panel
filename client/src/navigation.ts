import {
  Activity,
  LayoutDashboard,
  Boxes,
  ListChecks,
  BookOpen,
  CreditCard,
  Lock,
  Puzzle,
  ScrollText,
  Server as ServerIcon,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

export type AppTab = 'overview' | 'services' | 'servers' | 'uptime' | 'providers' | 'plugins' | 'operations' | 'events' | 'security' | 'docs' | 'plugin';
export type CoreNavGroup = 'Сеть' | 'Система';
export type CoreTabId = Exclude<AppTab, 'plugin'>;

export const CORE_TABS: { id: CoreTabId; label: string; group: CoreNavGroup; icon: LucideIcon }[] = [
  { id: 'overview', label: 'Сводка', group: 'Сеть', icon: LayoutDashboard },
  { id: 'servers', label: 'Серверы', group: 'Сеть', icon: ServerIcon },
  { id: 'services', label: 'Мои сервисы', group: 'Сеть', icon: Boxes },
  { id: 'uptime', label: 'Мониторинг', group: 'Сеть', icon: Activity },
  { id: 'providers', label: 'Провайдеры', group: 'Сеть', icon: CreditCard },
  { id: 'plugins', label: 'Каталог плагинов', group: 'Система', icon: Puzzle },
  { id: 'operations', label: 'Операции', group: 'Система', icon: ListChecks },
  { id: 'events', label: 'События', group: 'Система', icon: ScrollText },
  { id: 'security', label: 'Безопасность', group: 'Система', icon: Lock },
  { id: 'docs', label: 'Документация', group: 'Система', icon: BookOpen },
];

/** Разделы ядра, доступные гостю (мониторинг, безопасность и кабинеты провайдеров скрыты — сервер отвечает на них 403) */
export const GUEST_CORE_TABS: CoreTabId[] = ['servers', 'plugins', 'events', 'docs'];

/** Разделы ядра, доступные оператору: чтение нод, мониторинга, каталога плагинов, событий и документации */
export const OPERATOR_CORE_TABS: CoreTabId[] = ['servers', 'uptime', 'plugins', 'events', 'docs'];

/** Deep link не должен открывать гостю раздел ядра, которого нет в его меню; сервер всё равно ограничивает API отдельно. */
export function guestCanOpenTab(tab: AppTab): boolean {
  return tab === 'plugin' || GUEST_CORE_TABS.includes(tab as CoreTabId);
}

/** Оператору закрыты админские разделы; рабочая область доступна только плагину «sirena», разрешённому на сервере. */
export function operatorCanOpenTab(tab: AppTab, pluginId: string | null = null): boolean {
  if (tab === 'plugin') return pluginId === 'sirena';
  return OPERATOR_CORE_TABS.includes(tab as CoreTabId);
}
