import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { initDatabase } from '../src/db/index.js';
import {
  AGENT_MIN_RELEASE,
  AGENT_REPO,
  getAgentRelease,
  getServingAgentFile,
  isSupportedAgentRelease,
  provisionAgentAssets,
  refreshAgentRelease,
  resetAgentReleaseCache,
} from '../src/services/agent-assets.js';

const cache = mkdtempSync(path.join(tmpdir(), 'agent-cache-'));
beforeEach(() => {
  initDatabase();
  resetAgentReleaseCache();
  delete process.env.VELAFALL_UPDATE_CHECK;
});
afterEach(() => {
  rmSync(cache, { force: true, recursive: true });
  mkdirSync(cache, { recursive: true });
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete process.env.VELAFALL_UPDATE_CHECK;
});

function release(tag = AGENT_MIN_RELEASE) {
  const assets = ['install.sh', 'install.ps1', 'linux-amd64', 'linux-arm64', 'windows-amd64.exe', 'windows-arm64.exe'].map(name => ({
    name, digest: 'sha256:' + createHash('sha256').update(name).digest('hex'),
  }));
  return Response.json({ tag_name: tag, assets });
}

const redirect = () => Response.redirect('https://release-assets.githubusercontent.com/package', 302);

it.each(['linux', 'windows'] as const)('проверяет установщик и обе архитектуры %s из velafall-agent и повторно работает без сети', async platform => {
  const files = platform === 'windows'
    ? ['install.ps1', 'windows-amd64.exe', 'windows-arm64.exe']
    : ['install.sh', 'linux-amd64', 'linux-arm64'];
  const fetcher = vi.fn().mockResolvedValueOnce(release());
  for (const name of files) {
    fetcher.mockResolvedValueOnce(redirect()).mockResolvedValueOnce(new Response(name));
  }
  vi.stubGlobal('fetch', fetcher);
  await provisionAgentAssets(cache, platform, AGENT_MIN_RELEASE);
  await provisionAgentAssets(cache, platform, AGENT_MIN_RELEASE);
  expect(String(fetcher.mock.calls[0][0])).toBe(`https://api.github.com/repos/${AGENT_REPO}/releases/tags/${AGENT_MIN_RELEASE}`);
  expect(fetcher).toHaveBeenCalledTimes(1 + files.length * 2);
  for (const name of files) expect(readFileSync(path.join(cache, name), 'utf8')).toBe(name);
});

it('при несовпадении SHA-256 не публикует файл', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(release()).mockResolvedValueOnce(redirect())
    .mockResolvedValueOnce(new Response('broken')));
  await expect(provisionAgentAssets(cache, 'linux', AGENT_MIN_RELEASE)).rejects.toThrow('digest mismatch');
  expect(readdirSync(cache)).toEqual([]);
});

it('обновляет версию агента из API и перенаправления, отвергает несовместимые теги и уважает UPDATE_CHECK=0', async () => {
  expect(isSupportedAgentRelease('v1.6.0')).toBe(true);
  expect(isSupportedAgentRelease('v1.9.2')).toBe(true);
  expect(isSupportedAgentRelease('v1.5.1')).toBe(false);
  expect(isSupportedAgentRelease('v0.3.53')).toBe(false);
  expect(isSupportedAgentRelease('v2.0.0')).toBe(false);

  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json({ tag_name: 'v1.6.2' })));
  expect(await refreshAgentRelease(true)).toBe('v1.6.2');
  expect(getAgentRelease()).toBe('v1.6.2');

  resetAgentReleaseCache();
  vi.stubGlobal('fetch', vi.fn().mockImplementation(async (input) => {
    const url = String(input);
    if (url.includes('api.github.com')) return Response.json({ tag_name: 'v2.0.0' });
    return new Response(null, { status: 302, headers: { location: `https://github.com/${AGENT_REPO}/releases/tag/v1.6.5` } });
  }));
  expect(await refreshAgentRelease(true)).toBe('v1.6.5');

  process.env.VELAFALL_UPDATE_CHECK = '0';
  const fetcher = vi.fn();
  vi.stubGlobal('fetch', fetcher);
  expect(await refreshAgentRelease(true)).toBe('v1.6.5');
  expect(fetcher).not.toHaveBeenCalled();

  const dir = path.dirname(getServingAgentFile('linux-amd64'));
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'linux-amd64'), 'cached');
  expect(readFileSync(getServingAgentFile('linux-amd64'), 'utf8')).toBe('cached');
});
