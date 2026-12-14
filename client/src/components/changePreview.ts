import type { Server } from '../types';

export function changePreview(server: Server, fields: string[], warning: string) {
  const scope = fields.length ? 'Параметры — ' + fields.join(', ') + '.' : '';
  return [
    `Нода «${server.name}». Клиентских записей — ${server.client_count ?? 'нет данных'}.`,
    scope,
    warning,
    'Если применить параметры не удастся, панель вернёт в базе последнюю рабочую конфигурацию интерфейса.',
  ].filter(Boolean).join('\n');
}
