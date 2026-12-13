import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { db, getSetting, initDatabase } from '../src/db/index.js';
import { PluginRuntime, pluginsDir } from '../src/services/plugin-runtime.service.js';
import { createAdminApi } from './helpers/api.js';
import { startTestServer } from './test-app.js';

let env: Awaited<ReturnType<typeof startTestServer>>;
let admin: ReturnType<typeof createAdminApi>;

beforeAll(async () => {
  initDatabase();
  env = await startTestServer();
  admin = createAdminApi(env, 'plugin-updates');
});

afterAll(async () => {
  await env.close();
});

afterEach(async () => {
  vi.restoreAllMocks();
  db.exec('DROP TRIGGER IF EXISTS fail_installed_plugins_insert');
  db.exec('DROP TRIGGER IF EXISTS fail_installed_plugins_update');
  await PluginRuntime.unloadPlugin('transition-runtime').catch(() => {});
  await PluginRuntime.unloadPlugin('broken-update-runtime').catch(() => {});
  await PluginRuntime.removeBundles('atomic-update-runtime').catch(() => {});
  db.prepare('DELETE FROM server_plugin_instances').run();
  db.prepare('DELETE FROM installed_plugins').run();
  db.prepare('DELETE FROM plugin_bundles').run();
  db.prepare('DELETE FROM plugin_repos WHERE builtin = 0').run();
  db.prepare("UPDATE plugin_repos SET cached_catalog = NULL, last_error = NULL WHERE id = 'official'").run();
  db.prepare("DELETE FROM settings WHERE key IN ('broken_update_disposed', 'transition_disposed', 'atomic_old_disposed', 'atomic_new_disposed')").run();
  delete process.env.DEMENTIA_OFFICIAL_PLUGINS_URL;
});

function sha256(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

async function closeServer(srv: http.Server): Promise<void> {
  await new Promise<void>((resolve) => srv.close(() => resolve()));
}

async function startCatalogServer(getBody: () => unknown) {
  const srv = http.createServer((_req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(getBody()));
  });
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const addr = srv.address() as { port: number };
  return {
    url: `http://127.0.0.1:${addr.port}/catalog.json`,
    close: () => closeServer(srv),
  };
}

interface RuntimeCatalogState {
  pluginId: string;
  version: string;
  serverCode: string;
  clientCode: string;
  includeServer: boolean;
  serverSha256Override?: string;
  clientSha256Override?: string;
}

async function startRuntimeCatalog(state: RuntimeCatalogState) {
  const srv = http.createServer((req, res) => {
    if (req.url === '/server.mjs') {
      res.setHeader('content-type', 'application/javascript');
      res.end(state.serverCode);
      return;
    }
    if (req.url === '/client.mjs') {
      res.setHeader('content-type', 'application/javascript');
      res.end(state.clientCode);
      return;
    }
    const addr = srv.address() as { port: number };
    const base = `http://127.0.0.1:${addr.port}`;
    const runtime: Record<string, string> = {
      client_url: `${base}/client.mjs`,
      client_sha256: state.clientSha256Override ?? sha256(state.clientCode),
    };
    if (state.includeServer) {
      runtime.server_url = `${base}/server.mjs`;
      runtime.server_sha256 = state.serverSha256Override ?? sha256(state.serverCode);
    }
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({
      schema_version: 1,
      name: 'Runtime update regression catalog',
      description: 'test',
      plugins: [{
        id: state.pluginId,
        name: state.pluginId,
        short_description: 'Регрессионный runtime-плагин',
        description: 'Регрессионный runtime-плагин',
        author: 'Dementia Team',
        category: 'utility',
        version: state.version,
        kind: 'runtime',
        runtime,
        changelog: [{ version: state.version, date: '2026-12-13', changes: ['test'] }],
      }],
    }));
  });
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const addr = srv.address() as { port: number };
  return {
    url: `http://127.0.0.1:${addr.port}/catalog.json`,
    close: () => closeServer(srv),
  };
}

function versionedDockerPlugin(id: string, version: string) {
  return {
    id,
    name: id,
    short_description: 'Версионный docker-плагин',
    description: 'Версионный docker-плагин',
    author: 'Tester',
    category: 'utility',
    version,
    kind: 'docker-service',
    docker: { image: 'hashicorp/http-echo:latest' },
    changelog: [{ version, date: '2026-12-13', changes: ['test'] }],
  };
}

describe('Регрессии обновления runtime-плагинов', () => {
  it('переход server+client -> client-only выгружает серверный модуль после проверки нового клиента, а ошибка сохраняет старый', async () => {
    const state: RuntimeCatalogState = {
      pluginId: 'transition-runtime',
      version: '1.0.0',
      includeServer: true,
      serverCode: `export function register(ctx) {
  ctx.router.get('/ping', (_req, res) => res.json({ version: '1.0.0', plugin: ctx.pluginId }));
  ctx.registerProtocolProvider('vless', { getDeployScript: () => '# transition v1' });
  ctx.registerSubscriptionFormatter('transitionfmt', () => ({
    contentType: 'text/plain; charset=utf-8',
    ext: 'txt',
    body: 'v1',
  }));
  ctx.registerMenu([{ id: 'manage', label: 'Управление' }]);
  ctx.registerUninstallBlocker(() => [{ serverId: 999999, name: 'stale-blocker' }]);
  return () => { ctx.setSetting('transition_disposed', '1'); };
}
`,
      clientCode: `export function mount(el) { el.textContent = 'transition-client-v1'; }\n`,
    };
    const clientV2 = `export function mount(el) { el.textContent = 'transition-client-v2'; }\n`;
    const remote = await startRuntimeCatalog(state);
    process.env.DEMENTIA_OFFICIAL_PLUGINS_URL = remote.url;

    try {
      expect((await admin.api('/api/plugins/repos/official/sync', 'POST')).status).toBe(200);
      const installed = await admin.api('/api/plugins/transition-runtime/install', 'POST');
      expect(installed.status).toBe(200);
      expect(installed.body.installed_version).toBe('1.0.0');
      expect(installed.body.has_client_bundle).toBe(true);

      const ping1 = await admin.api('/api/p/transition-runtime/ping');
      expect(ping1.status).toBe(200);
      expect(ping1.body).toEqual({ version: '1.0.0', plugin: 'transition-runtime' });
      expect(PluginRuntime.hasProtocolProvider('vless')).toBe(true);
      expect(PluginRuntime.getSubscriptionFormatter('transitionfmt')).not.toBeNull();
      expect(PluginRuntime.getPluginMenu('transition-runtime')).toHaveLength(1);
      const blockedDelete = await admin.api('/api/plugins/transition-runtime', 'DELETE');
      expect(blockedDelete.status).toBe(409);
      expect(blockedDelete.body.error).toContain('stale-blocker');

      state.version = '1.5.0';
      state.includeServer = false;
      state.clientCode = clientV2;
      state.clientSha256Override = '0'.repeat(64);
      expect((await admin.api('/api/plugins/repos/official/sync', 'POST')).status).toBe(200);
      const badUpdate = await admin.api('/api/plugins/transition-runtime/install', 'POST');
      expect(badUpdate.status).toBe(502);

      const pingAfterBadUpdate = await admin.api('/api/p/transition-runtime/ping');
      expect(pingAfterBadUpdate.status).toBe(200);
      expect(pingAfterBadUpdate.body).toEqual({ version: '1.0.0', plugin: 'transition-runtime' });
      expect(PluginRuntime.hasProtocolProvider('vless')).toBe(true);
      expect(PluginRuntime.getSubscriptionFormatter('transitionfmt')).not.toBeNull();
      expect(db.prepare("SELECT version FROM installed_plugins WHERE id = 'transition-runtime'").get()).toEqual({ version: '1.0.0' });

      delete state.clientSha256Override;
      state.version = '2.0.0';
      expect((await admin.api('/api/plugins/repos/official/sync', 'POST')).status).toBe(200);
      const updated = await admin.api('/api/plugins/transition-runtime/install', 'POST');
      expect(updated.status).toBe(200);
      expect(updated.body.installed_version).toBe('2.0.0');
      expect(updated.body.has_client_bundle).toBe(true);

      expect((await admin.api('/api/p/transition-runtime/ping')).status).toBe(404);
      expect(PluginRuntime.hasLoadedServer('transition-runtime')).toBe(false);
      expect(PluginRuntime.hasProtocolProvider('vless')).toBe(false);
      expect(PluginRuntime.getSubscriptionFormatter('transitionfmt')).toBeNull();
      expect(PluginRuntime.getPluginMenu('transition-runtime')).toEqual([]);
      expect(getSetting('transition_disposed')).toBe('1');
      expect(db.prepare("SELECT 1 FROM plugin_bundles WHERE plugin_id = 'transition-runtime' AND file = 'server.mjs'").get()).toBeUndefined();
      expect(db.prepare("SELECT version FROM plugin_bundles WHERE plugin_id = 'transition-runtime' AND file = 'client.mjs'").get()).toEqual({ version: '2.0.0' });

      const clientResp = await env.request('/plugin-assets/transition-runtime/client.mjs');
      expect(clientResp.status).toBe(200);
      expect(await clientResp.text()).toContain('transition-client-v2');

      expect((await admin.api('/api/plugins/transition-runtime', 'DELETE')).status).toBe(200);
    } finally {
      await PluginRuntime.unloadPlugin('transition-runtime').catch(() => {});
      await remote.close();
    }
  });

  it('ошибка register нового server.mjs не выгружает прежнюю рабочую версию', async () => {
    const goodV1 = `export function register(ctx) {
  ctx.router.get('/ping', (_req, res) => res.json({ version: '1.0.0', plugin: ctx.pluginId }));
  return () => { ctx.setSetting('broken_update_disposed', '1'); };
}
`;
    const state: RuntimeCatalogState = {
      pluginId: 'broken-update-runtime',
      version: '1.0.0',
      includeServer: true,
      serverCode: goodV1,
      clientCode: `export function mount(el) { el.textContent = 'broken-update-client'; }\n`,
    };
    const remote = await startRuntimeCatalog(state);
    process.env.DEMENTIA_OFFICIAL_PLUGINS_URL = remote.url;

    try {
      expect((await admin.api('/api/plugins/repos/official/sync', 'POST')).status).toBe(200);
      expect((await admin.api('/api/plugins/broken-update-runtime/install', 'POST')).status).toBe(200);
      expect((await admin.api('/api/p/broken-update-runtime/ping')).status).toBe(200);

      state.version = '2.0.0';
      state.serverCode = `export function register() { throw new Error('broken v2'); }\n`;
      expect((await admin.api('/api/plugins/repos/official/sync', 'POST')).status).toBe(200);
      const failed = await admin.api('/api/plugins/broken-update-runtime/install', 'POST');
      expect(failed.status).toBe(500);

      const ping = await admin.api('/api/p/broken-update-runtime/ping');
      expect(ping.status).toBe(200);
      expect(ping.body).toEqual({ version: '1.0.0', plugin: 'broken-update-runtime' });
      expect(getSetting('broken_update_disposed')).toBeNull();
      expect(db.prepare("SELECT version FROM installed_plugins WHERE id = 'broken-update-runtime'").get()).toEqual({ version: '1.0.0' });
    } finally {
      await PluginRuntime.unloadPlugin('broken-update-runtime').catch(() => {});
      await remote.close();
    }
  });

  it('сбой записи манифеста откатывает бандлы, сохраняет прежний runtime и не удаляет его файлы', async () => {
    const state: RuntimeCatalogState = {
      pluginId: 'atomic-update-runtime',
      version: '1.0.0',
      includeServer: true,
      serverCode: `export function register(ctx) {
  ctx.router.get('/ping', (_req, res) => res.json({ version: '1.0.0', plugin: ctx.pluginId }));
  return () => { ctx.setSetting('atomic_old_disposed', '1'); };
}
`,
      clientCode: `export function mount(el) { el.textContent = 'atomic-client-v1'; }\n`,
    };
    const remote = await startRuntimeCatalog(state);
    process.env.DEMENTIA_OFFICIAL_PLUGINS_URL = remote.url;

    try {
      expect((await admin.api('/api/plugins/repos/official/sync', 'POST')).status).toBe(200);
      expect((await admin.api('/api/plugins/atomic-update-runtime/install', 'POST')).status).toBe(200);
      expect((await admin.api('/api/p/atomic-update-runtime/ping')).status).toBe(200);

      const rowsBefore = db.prepare(`
        SELECT file, version, sha256 FROM plugin_bundles
        WHERE plugin_id = 'atomic-update-runtime' ORDER BY file
      `).all();
      expect(rowsBefore).toHaveLength(2);
      expect(rowsBefore.every((row: { version: string }) => row.version === '1.0.0')).toBe(true);

      state.version = '2.0.0';
      state.serverCode = `export function register(ctx) {
  ctx.router.get('/ping', (_req, res) => res.json({ version: '2.0.0', plugin: ctx.pluginId }));
  return () => { ctx.setSetting('atomic_new_disposed', '1'); };
}
`;
      state.clientCode = `export function mount(el) { el.textContent = 'atomic-client-v2'; }\n`;
      expect((await admin.api('/api/plugins/repos/official/sync', 'POST')).status).toBe(200);

      db.exec(`
        CREATE TRIGGER fail_installed_plugins_insert BEFORE INSERT ON installed_plugins
        BEGIN SELECT RAISE(ABORT, 'forced installed_plugins failure'); END;
        CREATE TRIGGER fail_installed_plugins_update BEFORE UPDATE ON installed_plugins
        BEGIN SELECT RAISE(ABORT, 'forced installed_plugins failure'); END;
      `);
      const failed = await admin.api('/api/plugins/atomic-update-runtime/install', 'POST');
      expect(failed.status).toBe(500);
      db.exec('DROP TRIGGER IF EXISTS fail_installed_plugins_insert; DROP TRIGGER IF EXISTS fail_installed_plugins_update');

      const rowsAfterFailure = db.prepare(`
        SELECT file, version, sha256 FROM plugin_bundles
        WHERE plugin_id = 'atomic-update-runtime' ORDER BY file
      `).all();
      expect(rowsAfterFailure).toEqual(rowsBefore);
      expect(db.prepare("SELECT version FROM installed_plugins WHERE id = 'atomic-update-runtime'").get()).toEqual({ version: '1.0.0' });

      const pingAfterFailure = await admin.api('/api/p/atomic-update-runtime/ping');
      expect(pingAfterFailure.status).toBe(200);
      expect(pingAfterFailure.body).toEqual({ version: '1.0.0', plugin: 'atomic-update-runtime' });
      expect(getSetting('atomic_old_disposed')).toBeNull();
      expect(getSetting('atomic_new_disposed')).toBe('1');
      expect(fs.existsSync(path.join(pluginsDir, 'atomic-update-runtime', '1.0.0', 'server.mjs'))).toBe(true);
      expect(fs.existsSync(path.join(pluginsDir, 'atomic-update-runtime', '2.0.0'))).toBe(false);

      const updated = await admin.api('/api/plugins/atomic-update-runtime/install', 'POST');
      expect(updated.status).toBe(200);
      const pingAfterRetry = await admin.api('/api/p/atomic-update-runtime/ping');
      expect(pingAfterRetry.body).toEqual({ version: '2.0.0', plugin: 'atomic-update-runtime' });
      expect(getSetting('atomic_old_disposed')).toBe('1');
      const rowsAfterRetry = db.prepare(`
        SELECT file, version, sha256 FROM plugin_bundles
        WHERE plugin_id = 'atomic-update-runtime' ORDER BY file
      `).all() as { version: string }[];
      expect(rowsAfterRetry).toHaveLength(2);
      expect(rowsAfterRetry.every((row) => row.version === '2.0.0')).toBe(true);
      expect(fs.existsSync(path.join(pluginsDir, 'atomic-update-runtime', '1.0.0'))).toBe(false);
      expect(fs.existsSync(path.join(pluginsDir, 'atomic-update-runtime', '2.0.0', 'server.mjs'))).toBe(true);
    } finally {
      db.exec('DROP TRIGGER IF EXISTS fail_installed_plugins_insert; DROP TRIGGER IF EXISTS fail_installed_plugins_update');
      await PluginRuntime.unloadPlugin('atomic-update-runtime').catch(() => {});
      await remote.close();
    }
  });
});

describe('Регрессия порядка версий плагинов', () => {
  it('update_available и реальное обновление считают stable новее beta и beta.10 новее beta.2', async () => {
    let stableVersion = '1.0.0-beta.2';
    let betaVersion = '1.0.0-beta.2';
    let dotVersion = '1.0.0.beta.2';
    const remote = await startCatalogServer(() => ({
      schema_version: 1,
      name: 'Versioned Plugins',
      description: 'test',
      plugins: [
        versionedDockerPlugin('community.stablever', stableVersion),
        versionedDockerPlugin('community.betaver', betaVersion),
        versionedDockerPlugin('community.dotver', dotVersion),
      ],
    }));

    try {
      const added = await admin.api('/api/plugins/repos', 'POST', { url: remote.url });
      expect(added.status).toBe(201);

      const stableInstall = await admin.api('/api/plugins/community.stablever/install', 'POST');
      const betaInstall = await admin.api('/api/plugins/community.betaver/install', 'POST');
      const dotInstall = await admin.api('/api/plugins/community.dotver/install', 'POST');
      expect(stableInstall.status).toBe(200);
      expect(betaInstall.status).toBe(200);
      expect(dotInstall.status).toBe(200);
      expect(stableInstall.body.installed_version).toBe('1.0.0-beta.2');
      expect(betaInstall.body.installed_version).toBe('1.0.0-beta.2');
      expect(dotInstall.body.installed_version).toBe('1.0.0.beta.2');

      stableVersion = '1.0.0';
      betaVersion = '1.0.0-beta.10';
      dotVersion = '1.0.0.beta.10';
      expect((await admin.api(`/api/plugins/repos/${added.body.id}/sync`, 'POST')).status).toBe(200);

      const beforeUpdate = await admin.api('/api/plugins');
      const stableBefore = beforeUpdate.body.catalog.find((p: { id: string }) => p.id === 'community.stablever');
      const betaBefore = beforeUpdate.body.catalog.find((p: { id: string }) => p.id === 'community.betaver');
      const dotBefore = beforeUpdate.body.catalog.find((p: { id: string }) => p.id === 'community.dotver');
      expect(stableBefore.update_available).toBe(true);
      expect(betaBefore.update_available).toBe(true);
      expect(dotBefore.update_available).toBe(true);

      const stableUpdate = await admin.api('/api/plugins/community.stablever/install', 'POST');
      const betaUpdate = await admin.api('/api/plugins/community.betaver/install', 'POST');
      const dotUpdate = await admin.api('/api/plugins/community.dotver/install', 'POST');
      expect(stableUpdate.status).toBe(200);
      expect(betaUpdate.status).toBe(200);
      expect(dotUpdate.status).toBe(200);
      expect(stableUpdate.body.installed_version).toBe('1.0.0');
      expect(betaUpdate.body.installed_version).toBe('1.0.0-beta.10');
      expect(dotUpdate.body.installed_version).toBe('1.0.0.beta.10');

      const afterUpdate = await admin.api('/api/plugins');
      const stableAfter = afterUpdate.body.catalog.find((p: { id: string }) => p.id === 'community.stablever');
      const betaAfter = afterUpdate.body.catalog.find((p: { id: string }) => p.id === 'community.betaver');
      const dotAfter = afterUpdate.body.catalog.find((p: { id: string }) => p.id === 'community.dotver');
      expect(stableAfter.update_available).toBe(false);
      expect(betaAfter.update_available).toBe(false);
      expect(dotAfter.update_available).toBe(false);

      stableVersion = '1.0.0-beta.2';
      betaVersion = '1.0.0-beta.2';
      dotVersion = '1.0.0.beta.2';
      expect((await admin.api(`/api/plugins/repos/${added.body.id}/sync`, 'POST')).status).toBe(200);

      const reverseCatalog = await admin.api('/api/plugins');
      const stableReverse = reverseCatalog.body.catalog.find((p: { id: string }) => p.id === 'community.stablever');
      const betaReverse = reverseCatalog.body.catalog.find((p: { id: string }) => p.id === 'community.betaver');
      const dotReverse = reverseCatalog.body.catalog.find((p: { id: string }) => p.id === 'community.dotver');
      expect(stableReverse.update_available).toBe(false);
      expect(betaReverse.update_available).toBe(false);
      expect(dotReverse.update_available).toBe(false);
    } finally {
      await remote.close();
    }
  });
});
