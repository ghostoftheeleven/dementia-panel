import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { HttpError, readBodyLimited, readJsonLimited } from '../utils/http.js';
import { PANEL_VERSION, RELEASES_REPO } from './version.service.js';

export const AGENT_DIST = fileURLToPath(new URL(`../../../agent/dist/${PANEL_VERSION}/`, import.meta.url));
const maxBytes = 24 * 1024 * 1024;
type Platform = 'linux' | 'windows';
const pending = new Map<Platform, Promise<void>>();

// Only an administrator creating an invitation may populate this cache.
// Startup, upgrades and requests from anonymous clients never depend on GitHub.
export async function provisionAgentAssets(dir: string, platform: Platform = 'linux') {
  const names = platform === 'windows' ? ['windows-amd64.exe', 'windows-arm64.exe'] : ['linux-amd64', 'linux-arm64'];
  const missing = names.filter(name => !existsSync(path.join(dir, name)));
  if (!missing.length) return;
  const response = await fetch(`https://api.github.com/repos/${RELEASES_REPO}/releases/tags/${PANEL_VERSION}`, {
    redirect: 'error', signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error('release unavailable');
  const release = await readJsonLimited<{tag_name: string; assets: {name: string; digest: string}[]}>(
    response, 1024 * 1024, 'Описание релиза',
  );
  if (release.tag_name !== PANEL_VERSION) throw new Error('wrong release');
  await mkdir(dir, { recursive: true });
  for (const name of missing) {
    const asset = release.assets.find(item => item.name === name);
    if (!asset || !/^sha256:[a-f0-9]{64}$/.test(asset.digest)) throw new Error('missing digest');
    const signal = AbortSignal.timeout(30_000);
    const link = await fetch(`https://github.com/${RELEASES_REPO}/releases/download/${PANEL_VERSION}/${name}`, {
      redirect: 'manual', signal,
    });
    const target = new URL(link.headers.get('location') ?? '');
    if (link.status !== 302 || target.origin !== 'https://release-assets.githubusercontent.com') {
      throw new Error('unexpected redirect');
    }
    const binary = await fetch(target, { redirect: 'error', signal });
    if (!binary.ok) throw new Error('download failed');
    const data = await readBodyLimited(binary, maxBytes, 'Агент');
    if (!data.length || 'sha256:' + createHash('sha256').update(data).digest('hex') !== asset.digest) {
      throw new Error('digest mismatch');
    }
    const temp = path.join(dir, randomUUID());
    try {
      await writeFile(temp, data, { flag: 'wx' });
      await rename(temp, path.join(dir, name));
    } finally {
      await rm(temp, { force: true });
    }
  }
}

export function ensureAgentAssets(platform: Platform = 'linux') {
  const current = pending.get(platform);
  if (current) return current;
  const download = provisionAgentAssets(AGENT_DIST, platform).catch(() => {
    throw new HttpError(503, 'Не удалось получить проверенную сборку агента для этой версии панели. Проверьте доступ к релизу GitHub или выполните npm run build:agent в каталоге панели.');
  }).finally(() => { pending.delete(platform); });
  pending.set(platform, download);
  return download;
}
