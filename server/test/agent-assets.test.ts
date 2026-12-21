import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { provisionAgentAssets } from '../src/services/agent-assets.js';
import { PANEL_VERSION } from '../src/services/version.service.js';

const cache = mkdtempSync(path.join(tmpdir(), 'agent-cache-'));
afterEach(() => {
  rmSync(cache, { force: true, recursive: true });
  vi.unstubAllGlobals();
});

function release() {
  const assets = ['linux-amd64', 'linux-arm64'].map(name => ({
    name, digest: 'sha256:' + createHash('sha256').update(name).digest('hex'),
  }));
  return Response.json({ tag_name: PANEL_VERSION, assets });
}

const redirect = () => Response.redirect('https://release-assets.githubusercontent.com/package', 302);

it('проверяет обе архитектуры по digest релиза и повторно работает без сети', async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(release());
  for (const arch of ['linux-amd64', 'linux-arm64']) {
    fetcher.mockResolvedValueOnce(redirect()).mockResolvedValueOnce(new Response(arch));
  }
  vi.stubGlobal('fetch', fetcher);
  await provisionAgentAssets(cache);
  await provisionAgentAssets(cache);
  expect(fetcher).toHaveBeenCalledTimes(5);
  for (const arch of ['linux-amd64', 'linux-arm64']) expect(readFileSync(path.join(cache, arch), 'utf8')).toBe(arch);
});

it('при несовпадении SHA-256 не публикует бинарный файл', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(release()).mockResolvedValueOnce(redirect())
    .mockResolvedValueOnce(new Response('broken')));
  await expect(provisionAgentAssets(cache)).rejects.toThrow('digest mismatch');
  expect(readdirSync(cache)).toEqual([]);
});
