import { fetchWithAuth, READ_TIMEOUT_MS } from '../api/client';

/**
 * Запрос клиентского бандла плагина: как обычный запрос панели, а не сырой fetch.
 * fetchWithAuth обрабатывает 401 (стирает токен и шлёт auth_unauthorized), а чтения ограничены по времени.
 */
export async function pluginApiFetch(path: string, init: RequestInit = {}): Promise<unknown> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  const method = (init.method ?? 'GET').toUpperCase();
  const read = method === 'GET' || method === 'HEAD';
  const res = await fetchWithAuth(path, {
    ...init,
    headers,
    signal: init.signal ?? (read ? AbortSignal.timeout(READ_TIMEOUT_MS) : undefined),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error || `HTTP ${res.status}`);
  return data;
}
