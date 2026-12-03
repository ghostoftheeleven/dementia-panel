import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, initDatabase } from '../src/db/index.js';
import { PluginRuntime, type ProtocolProvider } from '../src/services/plugin-runtime.service.js';
import { isValidDnsDomain } from '../src/utils/vless-params.js';
import { createAdminApi, type TestEnv } from './helpers/api.js';
import { startTestServer } from './test-app.js';

const PASSWORD = 'TestPassword123!';

describe('Делегирование подбора сайта Reality внешнему плагину', () => {
  let env: TestEnv;
  let admin: ReturnType<typeof createAdminApi>;
  let vlessServerId: number;
  let awgServerId: number;
  let remoteServerId: number;
  let pickCalls: Record<string, unknown>[];

  const candidates = [
    { domain: 'dl.google.com', latency_ms: 35, suitable: true },
    { domain: 'my-custom.org', latency_ms: 52, suitable: true },
  ];

  function registerProvider(overrides: Partial<ProtocolProvider> = {}): void {
    PluginRuntime.registerTestProtocolProvider('vless', {
      getDeployScript: () => '# test deploy script',
      pickRealityTargets: async (opts = {}) => {
        pickCalls.push(opts);
        return { candidates };
      },
      ...overrides,
    });
  }

  beforeAll(async () => {
    initDatabase();
    env = await startTestServer();
    admin = createAdminApi(env, 'reality_cand_admin', PASSWORD);

    const vlessRes = await admin.api('/api/servers', 'POST', {
      protocol: 'vless',
      name: 'VlessNode',
      host: '198.51.100.10',
      ssh_password: 'test-password',
    });
    expect(vlessRes.status).toBe(201);
    vlessServerId = vlessRes.body.id;

    const awgRes = await admin.api('/api/servers', 'POST', {
      protocol: 'awg',
      name: 'AwgNode',
      host: '198.51.100.11',
      ssh_password: 'test-password',
    });
    expect(awgRes.status).toBe(201);
    awgServerId = awgRes.body.id;

    const rp = db.prepare("INSERT INTO remote_panels (name, base_url, token, status) VALUES ('TestRP', 'https://example.com', 'tok', 'active')").run();
    const rpId = Number(rp.lastInsertRowid);
    const remoteRes = await admin.api('/api/servers', 'POST', {
      protocol: 'vless',
      name: 'RemoteNode',
      host: '198.51.100.12',
      ssh_password: 'test-password',
    });
    remoteServerId = remoteRes.body.id;
    db.prepare('UPDATE servers SET remote_panel_id = ? WHERE id = ?').run(rpId, remoteServerId);
  });

  beforeEach(() => {
    pickCalls = [];
    registerProvider();
  });

  afterEach(() => {
    PluginRuntime.registerTestProtocolProvider('vless', null);
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await env?.close();
  });

  it('isValidDnsDomain: проверяет строгие доменные имена', () => {
    expect(isValidDnsDomain('dl.google.com')).toBe(true);
    expect(isValidDnsDomain('example.org')).toBe(true);
    expect(isValidDnsDomain('sub.domain.co.uk')).toBe(true);

    expect(isValidDnsDomain('')).toBe(false);
    expect(isValidDnsDomain('127.0.0.1')).toBe(false);
    expect(isValidDnsDomain('::1')).toBe(false);
    expect(isValidDnsDomain('http://google.com')).toBe(false);
    expect(isValidDnsDomain('https://google.com')).toBe(false);
    expect(isValidDnsDomain('google.com:443')).toBe(false);
    expect(isValidDnsDomain('google.com/path')).toBe(false);
    expect(isValidDnsDomain('user@google.com')).toBe(false);
    expect(isValidDnsDomain('bad_char.com')).toBe(false);
    expect(isValidDnsDomain('-invalid.com')).toBe(false);
    expect(isValidDnsDomain(null)).toBe(false);
    expect(isValidDnsDomain(undefined)).toBe(false);
  });

  it('отклоняет запрос для несуществующего сервера (404)', async () => {
    const res = await admin.api('/api/servers/999999/reality-candidates', 'POST', {});
    expect(res.status).toBe(404);
  });

  it('отклоняет запрос для удалённой/партнёрской ноды (400)', async () => {
    const res = await admin.api(`/api/servers/${remoteServerId}/reality-candidates`, 'POST', {});
    expect(res.status).toBe(400);
    expect(res.body.error).toContain('нода партнёра');
  });

  it('отклоняет запрос для AWG-ноды (400)', async () => {
    const res = await admin.api(`/api/servers/${awgServerId}/reality-candidates`, 'POST', {});
    expect(res.status).toBe(400);
    expect(res.body.error).toContain('только для VLESS');
  });

  it('отклоняет некорректный введённый домен до вызова плагина (400)', async () => {
    const badInputs = ['http://example.com', '127.0.0.1', 'example.com:443', 'bad domain', 'sub..com'];
    for (const bad of badInputs) {
      const res = await admin.api(`/api/servers/${vlessServerId}/reality-candidates`, 'POST', { domain: bad });
      expect(res.status).toBe(400);
    }
    expect(pickCalls).toHaveLength(0);
  });

  it('без protocol provider vless возвращает 409 с подсказкой установить плагин', async () => {
    PluginRuntime.registerTestProtocolProvider('vless', null);
    const res = await admin.api(`/api/servers/${vlessServerId}/reality-candidates`, 'POST', {});
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('Установите плагин «VLESS Reality» в каталоге плагинов');
  });

  it('делегирует проверку кандидатов плагину с id ноды и нормализованным доменом', async () => {
    const res = await admin.api(`/api/servers/${vlessServerId}/reality-candidates`, 'POST', {
      domain: 'MY-CUSTOM.ORG ',
    });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ candidates });
    expect(pickCalls).toEqual([{ serverId: vlessServerId, domain: 'my-custom.org' }]);
  });

  it('возвращает 502, если плагин ответил не контрактом подбора кандидатов', async () => {
    registerProvider({
      pickRealityTargets: async () => ({ unexpected: true }),
    });

    const res = await admin.api(`/api/servers/${vlessServerId}/reality-candidates`, 'POST', {});
    expect(res.status).toBe(502);
    expect(res.body.error).toContain('некорректный ответ подбора SNI');
  });
});
