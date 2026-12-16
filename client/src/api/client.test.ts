import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { request, READ_TIMEOUT_MS, ReadTimeoutError } from './client';

const okResponse = () => new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', vi.fn(async () => okResponse()));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('применяет 10-секундный таймаут к любому GET-запросу, а не только к старому белому списку', async () => {
  vi.mocked(fetch).mockImplementationOnce((_url, init) => new Promise((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
  }));

  const result = expect(request('/api/version', {}, 'Ошибка')).rejects.toBeInstanceOf(ReadTimeoutError);
  await vi.advanceTimersByTimeAsync(READ_TIMEOUT_MS);
  await result;
  expect(vi.mocked(fetch).mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal);
});

it('применяет таймаут и к HEAD-запросам', async () => {
  vi.mocked(fetch).mockImplementationOnce((_url, init) => new Promise((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
  }));

  const result = expect(request('/api/plugins', { method: 'HEAD' }, 'Ошибка')).rejects.toBeInstanceOf(ReadTimeoutError);
  await vi.advanceTimersByTimeAsync(READ_TIMEOUT_MS);
  await result;
});

it('не обрывает записи и долгие чтения архивов/выгрузок', async () => {
  await request('/api/servers', { method: 'POST' }, 'Ошибка');
  await request('/api/migration/download', {}, 'Ошибка');
  await request('/api/backups/abc/download?x=1', {}, 'Ошибка');
  await request('/api/events/export', {}, 'Ошибка');
  await request('/api/migration/archive', {}, 'Ошибка');

  for (const call of vi.mocked(fetch).mock.calls) {
    expect(call[1]?.signal).toBeUndefined();
  }
});

it('не заменяет внешний AbortSignal и не добавляет ему таймаут панели', async () => {
  const external = new AbortController();
  await request('/api/servers', { signal: external.signal }, 'Ошибка');
  expect(vi.mocked(fetch).mock.calls[0][1]?.signal).toBe(external.signal);

  vi.mocked(fetch).mockClear();
  await vi.advanceTimersByTimeAsync(READ_TIMEOUT_MS + 1);
  expect(vi.mocked(fetch)).not.toHaveBeenCalled();
  expect(external.signal.aborted).toBe(false);
});
