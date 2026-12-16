import type { PanelEvent } from './types';

export function eventLink(event: PanelEvent) {
  if (event.entity_kind === 'server' && /^\d+$/.test(event.entity_id ?? '')) return `#/servers/${event.entity_id}`;
  if (event.type.startsWith('uptime.')) return '#/uptime';
  if (event.type.startsWith('backup.')) return '#/security';
  if (event.type.startsWith('provider.')) return '#/providers';
  if (event.type.startsWith('sync.')) return '#/operations';
  return '#/events';
}
