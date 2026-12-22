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

export function sshUpgradeInfo(id: number, version: string | undefined, serverIds: number[]) {
  const job = sshUpgrades.get(id);
  if (!job && (version !== '1.4.0' || !serverIds.length)) return {};
  return { sshUpgrade: { serverIds, state: job?.state ?? 'idle', message: job?.message ?? '' } };
}
