import { expect, it, vi } from 'vitest';
import { request, READ_TIMEOUT_MS, ReadTimeoutError } from './client';

it('отменяет зависший опрос, но не обрывает команды и запросы архивов', async () => {
  vi.useFakeTimers();
  try {
    const fetch = vi.fn((_url: string, init: RequestInit) => {
      if (!init.signal) return Promise.resolve(new Response('{}'));
      return new Promise((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(new Error())));
    });
    vi.stubGlobal('fetch', fetch);
    const result = expect(request('/api/servers', {}, 'Ошибка')).rejects.toBeInstanceOf(ReadTimeoutError);
    await vi.advanceTimersByTimeAsync(READ_TIMEOUT_MS);
    await result;
    await request('/api/servers', {method:'POST'}, 'Ошибка');
    await request('/api/migration/download', {}, 'Ошибка');
    expect(fetch.mock.calls[1][1].signal).toBeUndefined();
    expect(fetch.mock.calls[2][1].signal).toBeUndefined();
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
