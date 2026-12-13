import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { db, initDatabase } from '../src/db/index.js';
import { validateCatalog } from '../src/services/plugin.service.js';
import { PluginRuntime, pluginsDir, type PluginRuntimeAccess } from '../src/services/plugin-runtime.service.js';
import { createAdminApi, type TestEnv } from './helpers/api.js';
import { startTestServer } from './test-app.js';

const VERSION = '1.0.0';
const PLUGIN_IDS = [
  'sdk5-caps-runtime',
  'sdk5-empty-runtime',
  'sdk5-legacy-runtime',
  'sdk5-good-widget',
  'sdk5-bad-widget',
  'sdk5-slow-widget',
  'sdk5-restart-runtime',
  'sdk5-install-runtime',
];

function sha256(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function runtimeManifest(id: string, sdkVersion?: number, permissions?: unknown) {
  return {
    id,
    name: `SDK test ${id}`,
    short_description: 'test',
    description: 'test',
    author: 'Dementia Team',
    category: 'utility',
    version: VERSION,
    kind: 'runtime',
    sdk_version: sdkVersion,
    permissions,
    runtime: {
      server_url: 'https://example.com/server.mjs',
      server_sha256: '0'.repeat(64),
    },
    changelog: [],
  };
}

function catalogWith(plugin: Record<string, unknown>) {
  return { schema_version: 1, name: 'SDK5 test catalog', description: '', plugins: [plugin] };
}

function writeBundle(id: string, code: string): void {
  const dir = path.join(pluginsDir, id, VERSION);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'server.mjs'), code, { mode: 0o600 });
}

async function loadRuntime(id: string, code: string, access?: PluginRuntimeAccess): Promise<void> {
  writeBundle(id, code);
  await PluginRuntime.loadPlugin(id, VERSION, {
    server_url: 'https://example.com/server.mjs',
    server_sha256: sha256(code),
  }, access);
}

function capsCode(key: string, widget = false): string {
  return `export function register(ctx) {
  globalThis[${JSON.stringify(key)}] = {
    db: 'db' in ctx,
    transaction: 'transaction' in ctx,
    ssh: 'ssh' in ctx,
    telegram: 'telegram' in ctx,
    settings: 'getSetting' in ctx && 'setSetting' in ctx,
    scheduler: 'scheduleInterval' in ctx,
    lifecycle: 'registerNodeTeardown' in ctx && 'registerReservedPorts' in ctx && 'registerUninstallBlocker' in ctx && 'registerNodeBadges' in ctx && 'getUsedPorts' in ctx,
    tls: 'tls' in ctx,
    secrets: 'encryptSecret' in ctx && 'decryptSecret' in ctx,
    protocols: 'registerProtocolProvider' in ctx,
    backups: 'registerBackupHook' in ctx,
    subscriptions: 'registerSubscriptionFormatter' in ctx,
    widget: 'registerDashboardWidget' in ctx,
    menu: 'registerMenu' in ctx,
    router: 'router' in ctx,
    events: 'events' in ctx,
    helpers: 'helpers' in ctx,
  };
  ${widget ? `ctx.registerDashboardWidget({ id: 'status', title: 'Статус', load: async () => ({ value: '3', detail: 'открыто', tone: 'warn' }) });` : ''}
}\n`;
}

let env: TestEnv;
let admin: ReturnType<typeof createAdminApi>;

beforeAll(async () => {
  initDatabase();
  env = await startTestServer();
  admin = createAdminApi(env, 'sdk5_admin');
});

afterAll(async () => {
  await env.close();
});

afterEach(async () => {
  for (const id of PLUGIN_IDS) {
    await PluginRuntime.removeBundles(id).catch(() => {});
  }
  db.prepare('DELETE FROM installed_plugins').run();
  db.prepare("UPDATE plugin_repos SET cached_catalog = NULL, last_error = NULL WHERE id = 'official'").run();
  vi.restoreAllMocks();
});

describe('Plugin SDK v5: манифест и разрешения', () => {
  it('требует уникальные известные permissions только у runtime-плагина SDK v5', () => {
    expect(() => validateCatalog(catalogWith(runtimeManifest('sdk5-caps-runtime', 5)), true)).toThrow(/permissions/);
    expect(() => validateCatalog(catalogWith(runtimeManifest('sdk5-caps-runtime', 5, 'db')), true)).toThrow(/массивом строк/);
    expect(() => validateCatalog(catalogWith(runtimeManifest('sdk5-caps-runtime', 5, ['db', 'database'])), true)).toThrow(/Неизвестное разрешение/);
    expect(() => validateCatalog(catalogWith(runtimeManifest('sdk5-caps-runtime', 5, ['db', 'ssh', 'db'])), true)).toThrow(/Дублирующееся разрешение/);

    const allPermissions = ['db', 'ssh', 'telegram', 'settings', 'scheduler', 'lifecycle', 'tls', 'secrets', 'protocols', 'backups', 'subscriptions'];
    const valid = validateCatalog(catalogWith(runtimeManifest('sdk5-caps-runtime', 5, allPermissions)), true);
    expect(valid.plugins[0].permissions).toEqual(allPermissions);
    const empty = validateCatalog(catalogWith(runtimeManifest('sdk5-caps-runtime', 5, [])), true);
    expect(empty.plugins[0].permissions).toEqual([]);

    for (const sdkVersion of [1, 4]) {
      const legacy = validateCatalog(catalogWith(runtimeManifest('sdk5-legacy-runtime', sdkVersion)), true);
      expect(legacy.plugins[0].permissions).toBeUndefined();
    }

    const dockerPlugin = {
      ...runtimeManifest('sdk5-docker-service', 5),
      kind: 'docker-service',
      runtime: undefined,
      docker: { image: 'nginx:alpine' },
    };
    expect(() => validateCatalog(catalogWith(dockerPlugin), true)).not.toThrow();
  });

  it('ограничивает контекст SDK v5 выданными разрешениями', async () => {
    const key = '__sdk5Caps';
    await loadRuntime('sdk5-caps-runtime', capsCode(key), {
      sdk_version: 5,
      permissions: ['db', 'ssh', 'telegram', 'settings', 'scheduler', 'lifecycle'],
    });
    const caps = (globalThis as Record<string, any>)[key];
    expect(caps).toMatchObject({
      db: true,
      transaction: true,
      ssh: true,
      telegram: true,
      settings: true,
      scheduler: true,
      lifecycle: true,
      tls: false,
      secrets: false,
      protocols: false,
      backups: false,
      subscriptions: false,
      widget: true,
      menu: true,
      router: true,
      events: true,
      helpers: true,
    });
    delete (globalThis as Record<string, unknown>)[key];
  });

  it('с пустым permissions оставляет только базовые и безопасные API', async () => {
    const key = '__sdk5EmptyCaps';
    await loadRuntime('sdk5-empty-runtime', capsCode(key), { sdk_version: 5, permissions: [] });
    const caps = (globalThis as Record<string, any>)[key];
    expect(caps).toMatchObject({
      db: false,
      ssh: false,
      telegram: false,
      settings: false,
      scheduler: false,
      lifecycle: false,
      tls: false,
      secrets: false,
      protocols: false,
      backups: false,
      subscriptions: false,
      widget: true,
      menu: true,
      router: true,
      events: true,
      helpers: true,
    });
    delete (globalThis as Record<string, unknown>)[key];
  });

  it('не меняет контекст плагинов SDK v1–v4', async () => {
    const key = '__sdk5LegacyCaps';
    await loadRuntime('sdk5-legacy-runtime', capsCode(key));
    const caps = (globalThis as Record<string, any>)[key];
    expect(caps).toMatchObject({
      db: true,
      ssh: true,
      telegram: true,
      settings: true,
      scheduler: true,
      lifecycle: true,
      tls: true,
      secrets: true,
      protocols: true,
      backups: true,
      subscriptions: true,
      widget: false,
      menu: true,
    });
    delete (globalThis as Record<string, unknown>)[key];
  });
});

describe('Plugin SDK v5: виджеты и загрузка', () => {
  it('возвращает виджеты администратору, изолирует ошибки и ограничивает ожидание', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await loadRuntime('sdk5-good-widget', `export function register(ctx) {
  ctx.registerDashboardWidget({ id: 'Main', title: '  Сирена  ', load: async () => ({ value: ' 7 ', detail: ' открытых инцидентов ', tone: 'warn' }) });
}\n`, { sdk_version: 5, permissions: [] });
    await loadRuntime('sdk5-bad-widget', `export function register(ctx) {
  ctx.registerDashboardWidget({ id: 'bad', title: 'Ошибка', load: async () => { throw new Error('boom'); } });
  ctx.registerDashboardWidget({ id: 'invalid', title: 'Невалидный', load: async () => ({ value: 1, detail: 'bad', tone: 'warn' }) });
}\n`, { sdk_version: 5, permissions: [] });
    await loadRuntime('sdk5-slow-widget', `export function register(ctx) {
  ctx.registerDashboardWidget({ id: 'slow', title: 'Медленный', load: () => new Promise(() => {}) });
}\n`, { sdk_version: 5, permissions: [] });

    const direct = await PluginRuntime.getDashboardWidgets(30);
    expect(direct).toEqual([
      { plugin_id: 'sdk5-good-widget', id: 'Main', title: 'Сирена', value: '7', detail: 'открытых инцидентов', tone: 'warn' },
    ]);

    await PluginRuntime.unloadPlugin('sdk5-slow-widget');
    const response = await admin.api('/api/plugins/widgets');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      widgets: [
        { plugin_id: 'sdk5-good-widget', id: 'Main', title: 'Сирена', value: '7', detail: 'открытых инцидентов', tone: 'warn' },
      ],
    });

    expect((await env.request('/api/plugins/widgets')).status).toBe(401);
    const guestPassword = 'GuestPassword456';
    expect((await admin.api('/api/auth/guest', 'PUT', {
      enabled: true,
      username: 'guest',
      password: guestPassword,
      current_password: 'TestPassword123!',
    })).status).toBe(200);
    const login = await env.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'guest', password: guestPassword }),
    });
    const loginBody = await login.json() as { token?: string };
    const guestResponse = await env.request('/api/plugins/widgets', {
      headers: { Authorization: `Bearer ${loginBody.token}` },
    });
    expect(guestResponse.status).toBe(403);
  });

  it('сохраняет разрешения и виджеты при загрузке установленного плагина после перезапуска', async () => {
    const key = '__sdk5RestartCaps';
    const code = capsCode(key, true);
    writeBundle('sdk5-restart-runtime', code);
    const manifest = {
      ...runtimeManifest('sdk5-restart-runtime', 5, ['db']),
      runtime: {
        server_url: 'https://example.com/server.mjs',
        server_sha256: sha256(code),
      },
    };
    db.prepare(`
      INSERT INTO installed_plugins (id, repo_id, version, enabled, manifest_json)
      VALUES ('sdk5-restart-runtime', 'official', ?, 1, ?)
    `).run(VERSION, JSON.stringify(manifest));

    await PluginRuntime.loadAllInstalled();

    expect(PluginRuntime.hasLoadedServer('sdk5-restart-runtime')).toBe(true);
    expect((globalThis as Record<string, any>)[key]).toMatchObject({ db: true, ssh: false, widget: true });
    await expect(PluginRuntime.getDashboardWidgets(100)).resolves.toEqual([
      { plugin_id: 'sdk5-restart-runtime', id: 'status', title: 'Статус', value: '3', detail: 'открыто', tone: 'warn' },
    ]);
    delete (globalThis as Record<string, unknown>)[key];
  });

  it('установка SDK v5 сохраняет permissions в манифесте и применяет их к контексту', async () => {
    const key = '__sdk5InstallCaps';
    const serverCode = capsCode(key, true).replace(
      'globalThis[',
      'ctx.router.get(\'/caps\', (_req, res) => res.json(globalThis[' + JSON.stringify(key) + ']));\n  globalThis[',
    );
    const srv = http.createServer((req, res) => {
      const addr = srv.address() as { port: number };
      const base = `http://127.0.0.1:${addr.port}`;
      if (req.url === '/server.mjs') {
        res.setHeader('content-type', 'application/javascript');
        res.end(serverCode);
        return;
      }
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(catalogWith({
        ...runtimeManifest('sdk5-install-runtime', 5, ['db', 'scheduler', 'lifecycle']),
        runtime: { server_url: `${base}/server.mjs`, server_sha256: sha256(serverCode) },
      })));
    });
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
    const addr = srv.address() as { port: number };
    const previous = process.env.DEMENTIA_OFFICIAL_PLUGINS_URL;
    process.env.DEMENTIA_OFFICIAL_PLUGINS_URL = `http://127.0.0.1:${addr.port}/catalog.json`;

    try {
      expect((await admin.api('/api/plugins/repos/official/sync', 'POST')).status).toBe(200);
      const installed = await admin.api('/api/plugins/sdk5-install-runtime/install', 'POST');
      expect(installed.status).toBe(200);
      expect(installed.body.permissions).toEqual(['db', 'scheduler', 'lifecycle']);

      const caps = await admin.api('/api/p/sdk5-install-runtime/caps');
      expect(caps.status).toBe(200);
      expect(caps.body).toMatchObject({ db: true, scheduler: true, lifecycle: true, ssh: false, telegram: false, settings: false });
      const stored = db.prepare('SELECT manifest_json FROM installed_plugins WHERE id = ?').get('sdk5-install-runtime') as { manifest_json: string };
      expect(JSON.parse(stored.manifest_json).permissions).toEqual(['db', 'scheduler', 'lifecycle']);
      expect((await admin.api('/api/plugins/widgets')).body.widgets).toEqual([
        { plugin_id: 'sdk5-install-runtime', id: 'status', title: 'Статус', value: '3', detail: 'открыто', tone: 'warn' },
      ]);
      const catalogRes = await admin.api('/api/plugins');
      expect(catalogRes.status).toBe(200);
      const item = catalogRes.body.catalog.find((p: { id: string }) => p.id === 'sdk5-install-runtime');
      expect(item?.installed_sdk_version).toBe(5);
      expect(item?.installed_permissions).toEqual(['db', 'scheduler', 'lifecycle']);
    } finally {
      if (previous === undefined) delete process.env.DEMENTIA_OFFICIAL_PLUGINS_URL;
      else process.env.DEMENTIA_OFFICIAL_PLUGINS_URL = previous;
      await new Promise<void>((resolve) => srv.close(() => resolve()));
      delete (globalThis as Record<string, unknown>)[key];
    }
  });
});
