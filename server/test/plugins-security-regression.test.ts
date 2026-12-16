import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db, initDatabase } from '../src/db/index.js';
import { AuthService } from '../src/services/auth.service.js';
import { PluginService } from '../src/services/plugin.service.js';
import { createAdminApi, type TestEnv } from './helpers/api.js';
import { insertServer } from './helpers/db.js';
import { startTestServer } from './test-app.js';

const dockerManifest = {
  id: 'community-echo',
  name: 'Community Echo',
  short_description: 'Тестовый docker-service',
  description: 'Тестовый docker-service',
  author: 'Test',
  category: 'utility',
  version: '1.0.0',
  kind: 'docker-service',
  docker: {
    image: 'alpine:3',
    script_url: 'https://plugins.example/install.sh',
    script_sha256: 'a'.repeat(64),
    ports: [{ host: 18080, container: 8080, protocol: 'tcp' }],
  },
};
const catalog = JSON.stringify({ schema_version: 1, name: 'Test repo', plugins: [dockerManifest] });

function insertRepo(): void {
  db.prepare(`INSERT OR REPLACE INTO plugin_repos (id, name, url, description, builtin, cached_catalog, last_synced_at)
    VALUES ('security-test', 'Security test', 'https://plugins.example/catalog.json', NULL, 0, ?, datetime('now'))`).run(catalog);
}

describe('регрессии безопасности каталога плагинов', () => {
  let env: TestEnv;
  let admin: ReturnType<typeof createAdminApi>;

  beforeAll(async () => {
    initDatabase();
    insertRepo();
    env = await startTestServer();
    admin = createAdminApi(env, 'plugsecadmin');
  });

  afterAll(async () => {
    await env.close();
  });

  it('не раскрывает URL скриптов и runtime-бандлов не-admin роли', async () => {
    await AuthService.saveOperatorSettingsAsync({ enabled: true, username: 'plugsecop', password: 'OperatorPass-123' });
    const login = await env.request('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'plugsecop', password: 'OperatorPass-123' }),
    });
    expect(login.status).toBe(200);
    const { token } = await login.json() as { token: string };

    const operatorList = await env.request('/api/plugins', { headers: { authorization: `Bearer ${token}` } });
    expect(operatorList.status).toBe(200);
    const listBody = await operatorList.json() as { catalog: Array<Record<string, any>> };
    const echo = listBody.catalog.find((item) => item.id === 'community-echo');
    expect(echo.docker.script_url).toBeUndefined();
    const awg = listBody.catalog.find((item) => item.id === 'amneziawg');
    expect(awg.runtime.server_url).toBeUndefined();
    expect(awg.runtime.client_url).toBeUndefined();

    const operatorOne = await env.request('/api/plugins/community-echo', { headers: { authorization: `Bearer ${token}` } });
    expect(operatorOne.status).toBe(403);

    const adminList = await admin.api('/api/plugins');
    const adminEcho = adminList.body.catalog.find((item: any) => item.id === 'community-echo');
    expect(adminEcho.docker.script_url).toBe(dockerManifest.docker.script_url);
  });

  it('материализует legacy-манифест {} из каталога в installed_plugins один раз', () => {
    db.prepare(`INSERT INTO installed_plugins (id, repo_id, version, enabled, manifest_json)
      VALUES ('community-echo', 'security-test', '1.0.0', 1, '{}')`).run();
    const serverId = insertServer({ name: 'Plugin materialize node' });

    PluginService.listServerPlugins(serverId);

    const stored = db.prepare('SELECT manifest_json FROM installed_plugins WHERE id = ?').get('community-echo') as { manifest_json: string };
    const manifest = JSON.parse(stored.manifest_json) as typeof dockerManifest;
    expect(manifest.docker.image).toBe('alpine:3');
    expect(manifest.docker.script_sha256).toBe('a'.repeat(64));
  });
});

describe('регрессии встроенных скриптов плагинов', () => {
  beforeAll(() => {
    initDatabase();
  });

  it('даже встроенный fallback-скрипт проверяется по закреплённому SHA-256', async () => {
    const badSha = '0'.repeat(64);
    const manifest = {
      id: 'midnight-protocol',
      name: 'Midnight Protocol',
      short_description: 'fallback test',
      category: 'network',
      version: '1.0.0',
      kind: 'docker-service',
      docker: {
        image: 'python:3-alpine',
        script_url: 'http://127.0.0.1:9/midnight.py',
        script_sha256: badSha,
        ports: [{ host: 17373, container: 7373, protocol: 'tcp' }],
      },
    };
    db.prepare('UPDATE plugin_repos SET cached_catalog = ? WHERE id = ?')
      .run(JSON.stringify({ schema_version: 1, name: 'official test', plugins: [manifest] }), 'official');
    await PluginService.installPlugin('midnight-protocol');
    const serverId = insertServer({ name: 'Bundled hash node' });

    await expect(PluginService.installOnServer(serverId, 'midnight-protocol'))
      .rejects.toThrow(/встроенного скрипта.*не совпала/i);
  });

});
