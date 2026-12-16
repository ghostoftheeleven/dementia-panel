export const API_BASE = '/api';

const TOKEN_KEY = 'dementia_token';
/** Ключ до переименования проекта (Demension, v0.1.3 и раньше) */
const LEGACY_TOKEN_KEY = 'demension_token';
let memoryToken: string | null = null;

export function getToken(): string | null {
  try {
    const legacy = localStorage.getItem(LEGACY_TOKEN_KEY);
    if (legacy) {
      localStorage.removeItem(LEGACY_TOKEN_KEY);
      if (!localStorage.getItem(TOKEN_KEY)) {
        memoryToken = legacy;
        localStorage.setItem(TOKEN_KEY, legacy);
      }
    }
    const current = localStorage.getItem(TOKEN_KEY);
    if (current) memoryToken = current;
    return current ?? memoryToken;
  } catch {
    return memoryToken;
  }
}

export function setToken(token: string) {
  memoryToken = token;
  try {
    localStorage.setItem(TOKEN_KEY, token);
  } catch {
    // storage недоступен (приватный режим) — сессия будет жить до перезагрузки страницы
  }
}

export function clearToken() {
  memoryToken = null;
  try {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(LEGACY_TOKEN_KEY);
  } catch {
    // ignore
  }
}

/** Чтения не должны зависать дольше короткого интервала опроса; записи не ограничиваем — они могут ждать операции на нодах */
export const READ_TIMEOUT_MS = 10_000;

export class ReadTimeoutError extends Error {
  constructor() {
    super('Превышено время ожидания ответа панели (10 с)');
    this.name = 'ReadTimeoutError';
  }
}

function isReadRequest(options: RequestInit): boolean {
  const method = (options.method ?? 'GET').toUpperCase();
  return method === 'GET' || method === 'HEAD';
}

export async function fetchWithAuth(url: string, options: RequestInit = {}): Promise<Response> {
  const token = getToken();
  const headers = new Headers(options.headers || {});

  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(url, { ...options, headers });
  if (res.status === 401 && token === getToken()) {
    clearToken();
    window.dispatchEvent(new Event('auth_unauthorized'));
  }

  return res;
}

/**
 * Текст ошибки из ответа; переносит не-JSON ответы (HTML прокси, пустое тело)
 */
export async function errorMessage(res: Response, fallback: string): Promise<string> {
  try {
    const data = await res.json();
    if (data && typeof data.error === 'string') return data.error;
  } catch {
    // не JSON
  }
  return `${fallback} (HTTP ${res.status})`;
}

/** Долгие или потоковые чтения (архивы и выгрузки) не ограничиваем коротким таймаутом интерфейса */
function isLongReadEndpoint(url: string): boolean {
  const segments = url.split('?', 1)[0].toLowerCase().split('/');
  return segments.some((segment) => segment === 'download' || segment === 'export' || segment === 'archive');
}

export async function request<T>(url: string, options: RequestInit, fallback: string): Promise<T> {
  // Таймаут включает чтение JSON. Внешний AbortSignal означает, что вызывающий код сам управляет сроком запроса.
  const bounded = isReadRequest(options) && !options.signal && !isLongReadEndpoint(url);
  const controller = bounded ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), READ_TIMEOUT_MS) : null;
  try {
    const res = await fetchWithAuth(url, controller ? { ...options, signal: controller.signal } : options);
    if (!res.ok) throw new Error(await errorMessage(res, fallback));
    return await res.json();
  } catch (error) {
    if (controller?.signal.aborted) throw new ReadTimeoutError();
    throw error;
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

export const json = (body: unknown): RequestInit => ({ body: JSON.stringify(body) });
