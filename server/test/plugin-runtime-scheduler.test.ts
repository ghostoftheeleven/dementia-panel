import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { initDatabase } from '../src/db/index.js';
import { PluginRuntime, pluginsDir } from '../src/services/plugin-runtime.service.js';

const PLUGIN_ID = 'scheduler-guard-runtime';
const VERSION = '1.0.0';
const STATE_KEY = '__schedulerGuardTest';

interface SchedulerState {
  started: number;
  finished: number;
  resolvers: Array<() => void>;
}

function sha256(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function state(): SchedulerState {
  return (globalThis as Record<string, SchedulerState>)[STATE_KEY];
}

async function loadSchedulerRuntime(serverCode: string): Promise<void> {
  const dir = path.join(pluginsDir, PLUGIN_ID, VERSION);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'server.mjs'), serverCode, { mode: 0o600 });
  await PluginRuntime.loadPlugin(PLUGIN_ID, VERSION, {
    server_url: 'https://example.com/server.mjs',
    server_sha256: sha256(serverCode),
  });
}

beforeAll(() => {
  initDatabase();
});

afterAll(async () => {
  await PluginRuntime.removeBundles(PLUGIN_ID).catch(() => {});
  delete (globalThis as Record<string, unknown>)[STATE_KEY];
});

afterEach(async () => {
  for (const resolve of state()?.resolvers?.splice(0) ?? []) resolve();
  await PluginRuntime.unloadPlugin(PLUGIN_ID).catch(() => {});
});

describe('Plugin SDK scheduleInterval', () => {
  it('не запускает следующую async-задачу, пока предыдущая ещё выполняется', async () => {
    const serverCode = `export function register(ctx) {
  globalThis.${STATE_KEY} = { started: 0, finished: 0, resolvers: [] };
  const state = globalThis.${STATE_KEY};
  ctx.scheduleInterval(async () => {
    state.started += 1;
    await new Promise((resolve) => state.resolvers.push(resolve));
    state.finished += 1;
  }, 5);
}\n`;
    await loadSchedulerRuntime(serverCode);

    await vi.waitFor(() => expect(state().started).toBe(1), { timeout: 300, interval: 5 });
    await new Promise((resolve) => setTimeout(resolve, 35));
    expect(state().started).toBe(1);

    state().resolvers.shift()?.();
    await vi.waitFor(() => expect(state().finished).toBe(1), { timeout: 300, interval: 5 });
    await vi.waitFor(() => expect(state().started).toBeGreaterThan(1), { timeout: 300, interval: 5 });

    for (const resolve of state().resolvers.splice(0)) resolve();
    await PluginRuntime.unloadPlugin(PLUGIN_ID);
  });

  it('при выгрузке отменяет новые запуски и ждёт уже выполняющуюся async-задачу', async () => {
    const serverCode = `export function register(ctx) {
  globalThis.${STATE_KEY} = { started: 0, finished: 0, resolvers: [] };
  const state = globalThis.${STATE_KEY};
  ctx.scheduleInterval(async () => {
    state.started += 1;
    await new Promise((resolve) => state.resolvers.push(resolve));
    state.finished += 1;
  }, 5);
}\n`;
    await loadSchedulerRuntime(serverCode);
    await vi.waitFor(() => expect(state().started).toBe(1), { timeout: 300, interval: 5 });

    let unloadResolved = false;
    const unloading = PluginRuntime.unloadPlugin(PLUGIN_ID).then(() => {
      unloadResolved = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 55));
    expect(unloadResolved).toBe(false);
    expect(state().started).toBe(1);

    state().resolvers.shift()?.();
    await unloading;
    expect(unloadResolved).toBe(true);
    expect(state().finished).toBe(1);

    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(state().started).toBe(1);
  });
});
