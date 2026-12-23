import { isSupportedAgentRelease } from './agent-assets.js';
import { compareVersions } from './version.service.js';

// SSH is a single, non-replayable operation. Never resume an interrupted
// installer automatically. A fresh heartbeat remains the source of truth.
export interface UpgradeProgress {
  state: 'running' | 'succeeded' | 'failed';
  message: string;
}

export const sshUpgrades = new Map<number, UpgradeProgress>();

export function upgradingViaSsh(id: number) {
  return sshUpgrades.get(id)?.state === 'running';
}

export function needsLegacyUpgrade(version: string | undefined, release: string | null | undefined) {
  if (!version || isSupportedAgentRelease(release)) return false;
  return compareVersions('v' + version, 'v1.4.0') >= 0 && compareVersions('v' + version, 'v1.6.0') < 0;
}

export function sshUpgradeInfo(id: number, version: string | undefined, release: string | null | undefined, serverIds: number[]) {
  const job = sshUpgrades.get(id);
  if (!job && (!needsLegacyUpgrade(version, release) || !serverIds.length)) return {};
  return { sshUpgrade: { serverIds, state: job?.state ?? 'idle', message: job?.message ?? '' } };
}
