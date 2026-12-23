import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { dataDir } from '../config.js';
import { getSetting, setSetting } from '../db/index.js';
import { panelEnv } from '../utils/env.js';
import { HttpError, readBodyLimited, readJsonLimited } from '../utils/http.js';
import { compareVersions, PANEL_VERSION, parseVersion } from './version.service.js';

export const AGENT_REPO = 'ghostoftheeleven/velafall-agent';
export const AGENT_MIN_RELEASE = 'v1.6.0';
export const AGENT_MAX_MAJOR = 1;
export const AGENT_DIST_ROOT = path.join(dataDir, 'agent');

export type AgentFileName =
  | 'install.sh'
  | 'install.ps1'
  | 'linux-amd64'
  | 'linux-arm64'
  | 'windows-amd64.exe'
  | 'windows-arm64.exe';

type Platform = 'linux' | 'windows';

const RELEASES_URL = `https://github.com/${AGENT_REPO}/releases`;
const LATEST_RELEASE_API = `https://api.github.com/repos/${AGENT_REPO}/releases/latest`;
const LATEST_RELEASE_PAGE = `${RELEASES_URL}/latest`;
const LATEST_TAG_LOCATION = /^https:\/\/github\.com\/ghostoftheeleven\/velafall-agent\/releases\/tag\/(v\d{1,4}\.\d{1,4}\.\d{1,6})$/;
const SETTING_KEY = 'agent_latest_release';

const CHECK_TTL_MS = 6 * 60 * 60 * 1000;
const ERROR_TTL_MS = 30 * 60 * 1000;
const FORCE_MIN_INTERVAL_MS = 15 * 1000;
const REQUEST_TIMEOUT_MS = 10_000;
const maxBytes = 24 * 1024 * 1024;

interface ReleaseCheckState {
  latest: string | null;
  checkedAt: number;
  failed: boolean;
}

let releaseState: ReleaseCheckState | null = null;
let releaseInflight: Promise<string> | null = null;
const pending = new Map<string, Promise<{ release: string; dir: string }>>();

export function isSupportedAgentRelease(tag: unknown): tag is string {
  const parsed = parseVersion(tag);
  if (!parsed || parsed[0] !== AGENT_MAX_MAJOR) return false;
  return compareVersions(tag as string, AGENT_MIN_RELEASE) >= 0;
}

function readStoredRelease(): string | null {
  try {
    const value = getSetting(SETTING_KEY);
    return isSupportedAgentRelease(value) ? value : null;
  } catch {
    return null;
  }
}

function storeRelease(tag: string): void {
  try {
    setSetting(SETTING_KEY, tag);
  } catch {
    // БД может быть ещё не инициализирована или заблокирована
  }
}

export function getAgentRelease(): string {
  let best = AGENT_MIN_RELEASE;
  for (const candidate of [releaseState?.latest, readStoredRelease()]) {
    if (isSupportedAgentRelease(candidate) && compareVersions(candidate, best) > 0) {
      best = candidate;
    }
  }
  return best;
}

export function resetAgentReleaseCache(): void {
  releaseState = null;
  releaseInflight = null;
}

function isReleaseStale(force: boolean): boolean {
  if (!releaseState) return true;
  const age = Date.now() - releaseState.checkedAt;
  if (force) return age >= FORCE_MIN_INTERVAL_MS;
  return age >= (releaseState.failed ? ERROR_TTL_MS : CHECK_TTL_MS);
}

async function fetchLatestAgentTag(): Promise<string> {
  const userAgent = `velafall-panel/${PANEL_VERSION}`;
  try {
    const res = await fetch(LATEST_RELEASE_API, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': userAgent },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = await readJsonLimited<{ tag_name?: unknown }>(res, 1024 * 1024, 'Описание релиза агента');
    if (isSupportedAgentRelease(body?.tag_name)) return body.tag_name;
    throw new Error('unsupported agent release tag');
  } catch {
    const res = await fetch(LATEST_RELEASE_PAGE, {
      method: 'HEAD',
      redirect: 'manual',
      headers: { 'User-Agent': userAgent },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const location = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
    const match = location ? LATEST_TAG_LOCATION.exec(location.trim()) : null;
    if (match && isSupportedAgentRelease(match[1])) return match[1];
    throw new Error('agent release redirect unavailable');
  }
}

export async function refreshAgentRelease(force = false): Promise<string> {
  if (panelEnv('UPDATE_CHECK') === '0') return getAgentRelease();
  if (!isReleaseStale(force)) return getAgentRelease();
  releaseInflight ??= (async () => {
    try {
      const tag = await fetchLatestAgentTag();
      const current = getAgentRelease();
      const chosen = compareVersions(tag, current) > 0 ? tag : current;
      releaseState = { latest: chosen, checkedAt: Date.now(), failed: false };
      if (compareVersions(chosen, current) > 0 || readStoredRelease() !== chosen) {
        storeRelease(chosen);
      }
    } catch {
      releaseState = { latest: releaseState?.latest ?? readStoredRelease(), checkedAt: Date.now(), failed: true };
    }
    return getAgentRelease();
  })().finally(() => {
    releaseInflight = null;
  });
  return releaseInflight;
}

export function agentDistDir(release = getAgentRelease()): string {
  return path.join(AGENT_DIST_ROOT, release);
}

export function agentFilePath(name: AgentFileName, release = getAgentRelease()): string {
  return path.join(agentDistDir(release), name);
}

export function getServingAgentFile(name: AgentFileName): string {
  const preferred = agentFilePath(name, getAgentRelease());
  if (existsSync(preferred)) return preferred;
  try {
    const entries = readdirSync(AGENT_DIST_ROOT, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && isSupportedAgentRelease(entry.name))
      .map(entry => entry.name)
      .sort((a, b) => compareVersions(b, a));
    for (const tag of entries) {
      const candidate = path.join(AGENT_DIST_ROOT, tag, name);
      if (existsSync(candidate)) return candidate;
    }
  } catch {
    // каталог кэша может ещё не существовать
  }
  return preferred;
}

// Only an administrator creating an invitation or upgrade command may populate this cache.
// Startup and requests from anonymous clients never depend on GitHub.
export async function provisionAgentAssets(dir: string, platform: Platform = 'linux', releaseTag = getAgentRelease()) {
  const names: AgentFileName[] = platform === 'windows'
    ? ['install.ps1', 'windows-amd64.exe', 'windows-arm64.exe']
    : ['install.sh', 'linux-amd64', 'linux-arm64'];
  const missing = names.filter(name => !existsSync(path.join(dir, name)));
  if (!missing.length) return;
  const response = await fetch(`https://api.github.com/repos/${AGENT_REPO}/releases/tags/${releaseTag}`, {
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error('release unavailable');
  const release = await readJsonLimited<{ tag_name: string; assets: { name: string; digest: string }[] }>(
    response, 1024 * 1024, 'Описание релиза',
  );
  if (release.tag_name !== releaseTag) throw new Error('wrong release');
  await mkdir(dir, { recursive: true });
  for (const name of missing) {
    const asset = release.assets.find(item => item.name === name);
    if (!asset || !/^sha256:[a-f0-9]{64}$/.test(asset.digest)) throw new Error('missing digest');
    const signal = AbortSignal.timeout(30_000);
    const link = await fetch(`https://github.com/${AGENT_REPO}/releases/download/${releaseTag}/${name}`, {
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

export async function ensureAgentAssets(platform: Platform = 'linux'): Promise<{ release: string; dir: string }> {
  await refreshAgentRelease().catch(() => {});
  const release = getAgentRelease();
  const dir = agentDistDir(release);
  const key = `${release}:${platform}`;
  const current = pending.get(key);
  if (current) return current;
  const download = provisionAgentAssets(dir, platform, release).then(() => ({ release, dir })).catch(() => {
    throw new HttpError(503, 'Не удалось получить проверенную сборку агента из релиза velafall-agent на GitHub. Проверьте доступ к GitHub.');
  }).finally(() => { pending.delete(key); });
  pending.set(key, download);
  return download;
}
