import { getSetting, setSetting, transaction } from '../db/index.js';

const kinds = ['backup', 'verify', 'mirror'] as const;
const phases = ['preparing', 'upload', 'rotation', 'download', 'restore'] as const;
type Phase = typeof phases[number];
type Result = 'success' | 'warning' | 'failed';
type Operation = {
  kind: typeof kinds[number];
  started_at: string;
  finished_at: string | null;
  state: Result | 'review' | 'running';
  phase: Phase | null;
};

const pending = 'backup_operation_pending';
const history = 'backup_operations';
let active: Operation | null = null;

function read(key: string): Operation[] {
  try {
    const rows = JSON.parse(getSetting(key) ?? '[]');
    if (!Array.isArray(rows)) return [];
    return rows.slice(0, key === pending ? 1 : 30).flatMap(row => {
      if (!row || !kinds.includes(row.kind) || !Number.isFinite(Date.parse(row.started_at))) return [];
      const state = key === pending ? 'review' : row.state;
      if (!['success', 'warning', 'failed', 'review'].includes(state)) return [];
      return [{
        kind: row.kind, state, phase: null, started_at: new Date(row.started_at).toISOString(),
        finished_at: state === 'review' ? null : new Date(row.finished_at).toISOString(),
      }];
    });
  } catch { return []; }
}

export function listBackupOperations() {
  return [...(active ? [active] : read(pending)), ...read(history)].slice(0, 30);
}

// Создание и проверка уже взаимоисключающие. Маркер запуска не является очередью команд.
export function beginBackupOperation(kind: Operation['kind']) {
  const row: Operation = { kind, started_at: new Date().toISOString(), finished_at: null, state: 'running', phase: 'preparing' };
  const previous = listBackupOperations().slice(0, 29);
  transaction(() => {
    setSetting(history, JSON.stringify(previous));
    setSetting(pending, JSON.stringify([row]));
  });
  active = row;
  return {
    phase(value: Phase) { row.phase = value; },
    finish(state: Result) {
      active = null;
      const done = { ...row, state, finished_at: new Date().toISOString() };
      transaction(() => {
        setSetting(history, JSON.stringify([done, ...previous]));
        setSetting(pending, null);
      });
    },
  };
}
