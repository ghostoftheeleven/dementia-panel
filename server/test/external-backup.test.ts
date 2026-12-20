import { afterEach, expect, it, vi } from 'vitest';
import { S3Client } from '@aws-sdk/client-s3';
import { WebDavStorage } from '../src/services/backup-storage.js';
import { S3BackupStorage } from '../src/services/s3-backup-storage.js';

const name = 'dementia-2026-12-16T10-00-00Z.dpm';
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('WebDAV использует только выделенный HTTPS-каталог и не следует редиректам', async () => {
  vi.stubEnv('VELAFALL_WEBDAV_USER', 'user');
  vi.stubEnv('VELAFALL_WEBDAV_PASSWORD', 'test');
  vi.stubEnv('VELAFALL_WEBDAV_URL', 'http://dav.example');
  expect(() => new WebDavStorage()).toThrow('WebDAV');
  vi.stubEnv('VELAFALL_WEBDAV_URL', 'https://dav.example/base/');
  const xml = ['/base/dementia-panel/', '/other/', 'https://bad.example/base/dementia-panel/', '/base/dementia-panel/sub/']
    .map(path => `<d:response><d:href>${path}${name}</d:href></d:response>`).join('');
  const mock = vi.fn().mockResolvedValueOnce(new Response(xml, { status: 207 }));
  vi.stubGlobal('fetch', mock);
  const storage = new WebDavStorage();
  expect(await storage.list()).toMatchObject([{ name }]);
  expect(mock).toHaveBeenCalledWith('https://dav.example/base/dementia-panel/', expect.objectContaining({
    method: 'PROPFIND', redirect: 'error', headers: expect.objectContaining({ Depth: '1' }),
  }));
  await expect(storage.delete('../file')).rejects.toThrow();
  expect(mock).toHaveBeenCalledTimes(1);
});

it('S3 ограничивает ключи, читает все страницы и отклоняет повтор курсора', async () => {
  vi.stubEnv('VELAFALL_S3_ACCESS_KEY', 'sample');
  vi.stubEnv('VELAFALL_S3_SECRET_KEY', 'test');
  vi.stubEnv('VELAFALL_S3_BUCKET', 'panel');
  vi.stubEnv('VELAFALL_S3_ENDPOINT', 'http://s3.example');
  expect(() => new S3BackupStorage()).toThrow('S3');
  vi.stubEnv('VELAFALL_S3_ENDPOINT', 'https://s3.example');
  const storage = new S3BackupStorage();
  const next = { IsTruncated: true, NextContinuationToken: 'next', Contents: [{ Key: 'other/' + name }] };
  const send = vi.spyOn(S3Client.prototype, 'send').mockResolvedValueOnce(next)
    .mockResolvedValueOnce({ Contents: [{ Key: 'dementia-panel/' + name, Size: 7 }] });
  expect(await storage.list()).toMatchObject([{ name, size: 7 }]);
  expect(send.mock.calls[1][0].input).toMatchObject({ ContinuationToken: 'next', Prefix: 'dementia-panel/' });
  send.mockResolvedValueOnce({}).mockResolvedValueOnce({ Body: { transformToWebStream: () => new Response('archive').body } });
  await storage.upload(name, Buffer.from('archive'));
  expect(send.mock.calls[2][0].input).toMatchObject({ Key: 'dementia-panel/' + name, IfNoneMatch: '*' });
  expect((await storage.download(name)).toString()).toBe('archive');
  await expect(storage.delete('../file')).rejects.toThrow();
  send.mockResolvedValue(next);
  await expect(storage.list()).rejects.toThrow('пагинация');
  send.mockRejectedValueOnce(new Error('private-detail'));
  await expect(storage.test()).rejects.toThrow('Ошибка S3');
});
