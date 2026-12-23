import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db, initDatabase, setSetting } from '../src/db/index.js';
import { AuthService } from '../src/services/auth.service.js';
import { encryptSecret } from '../src/services/secrets.service.js';
import { createAdminApi, type TestEnv } from './helpers/api.js';
import { insertServer } from './helpers/db.js';
import { startTestServer } from './test-app.js';

const SSH_SECRET = 'SUPER_SECRET_PASS';
const SUBSCRIBER_SECRET = 'sub_test_SUPER_SECRET_TOKEN';
const PROVIDER_SECRET = 'PROVIDER_SECRET_PASSWORD';
const CF_SECRET = 'CF_SECRET_TOKEN_123';
const TELEGRAM_SECRET = 'TELEGRAM_BOT_SECRET_123';
const RECOVERY_SECRET = 'BACKUP_RECOVERY_SECRET_123';
const MANIFEST_SECRET = 'PLUGIN_MANIFEST_SECRET_123';

function tokenFor(username: string, password: string): string {
  const result = AuthService.loginWithTotp(username, password);
  if (!result || typeof result === 'string') throw new Error(`Не удалось войти как ${username}`);
  return result.token;
}

describe('OpenAPI и диагностический экспорт', () => {
  let env: TestEnv;
  let admin: ReturnType<typeof createAdminApi>;
  let guestToken: string;
  let operatorToken: string;

  const requestAs = (path: string, token: string) =>
    env.request(path, { headers: { Authorization: `Bearer ${token}` } });

  beforeAll(async () => {
    initDatabase();
    env = await startTestServer();
    admin = createAdminApi(env, 'diag_admin', 'AdminPassword123!');

    AuthService.saveGuestSettings({ enabled: true, username: 'diag_guest', password: 'GuestPassword123!' });
    await AuthService.saveOperatorSettingsAsync({ enabled: true, username: 'diag_operator', password: 'OperatorPassword123!' });
    guestToken = tokenFor('diag_guest', 'GuestPassword123!');
    operatorToken = tokenFor('diag_operator', 'OperatorPassword123!');

    insertServer({ name: 'Diagnostics node', sshPassword: SSH_SECRET });
    db.prepare('INSERT INTO subscribers (name, token) VALUES (?, ?)').run('Diagnostics subscriber', SUBSCRIBER_SECRET);
    db.prepare(`
      INSERT INTO provider_accounts (target_type, target_id, url, login, password, amount, currency)
      VALUES ('panel', 0, 'https://provider.example', 'provider-login', ?, 1000, 'RUB')
    `).run(encryptSecret(PROVIDER_SECRET));
    db.prepare(`
      INSERT INTO installed_plugins (id, repo_id, version, enabled, manifest_json)
      VALUES ('diagnostics-test', 'official', '1.2.3', 1, ?)
    `).run(JSON.stringify({ url: `https://user:${MANIFEST_SECRET}@example.invalid/catalog.json` }));
    setSetting('cf_token', encryptSecret(CF_SECRET));
    setSetting('telegram_bot_token', encryptSecret(TELEGRAM_SECRET));
    setSetting('backup_recovery_key', encryptSecret(RECOVERY_SECRET));
    db.prepare('INSERT INTO events (level, type, message) VALUES (?, ?, ?)').run(
      'warning',
      'server.warning',
      'Проверка Bearer abcdef1234567890abcdef, sub_live_secret_token_123, dpk_plugin_secret_123',
    );
    db.prepare('INSERT INTO events (level, type, message) VALUES (?, ?, ?)').run(
      'error',
      'auth.login_failed',
      'auth-события не входят в диагностику',
    );
  });

  afterAll(async () => {
    await env.close();
  });

  it('отдаёт OpenAPI 3.1 с версией API и основными путями', async () => {
    const res = await admin.api('/api/settings/openapi.json');
    expect(res.status).toBe(200);
    expect(res.headers.get('x-api-version')).toBe('1');
    expect(res.body.openapi).toBe('3.1.0');
    expect(res.body.info.title).toBe('Velafall Panel API');
    expect(res.body.components.securitySchemes.bearerAuth).toEqual({ type: 'http', scheme: 'bearer' });

    for (const path of [
      '/api/health',
      '/api/overview',
      '/api/servers',
      '/api/servers/{id}/metrics',
      '/api/servers/metrics/compare',
      '/api/subscribers',
      '/api/subscribers/tariffs',
      '/api/subscribers/bulk-extend',
      '/api/subscribers/export.csv',
      '/api/providers',
      '/api/providers/analytics',
      '/api/providers/budgets',
      '/api/providers/export.csv',
      '/api/uptime',
      '/api/uptime/public',
      '/api/uptime/public.rss',
      '/api/backups',
      '/api/plugins',
      '/api/plugins/{id}/health',
      '/api/plugins/{id}/history',
      '/api/plugins/{id}/rollback',
      '/api/settings/openapi.json',
      '/api/settings/diagnostics',
      '/api/metrics',
    ]) {
      expect(res.body.paths, path).toHaveProperty(path);
    }
  });

  it('закрывает OpenAPI для гостя', async () => {
    const res = await requestAs('/api/settings/openapi.json', guestToken);
    expect(res.status).toBe(403);
  });

  it('отдаёт диагностику без секретов и с маскировкой токенов в событиях', async () => {
    const res = await admin.api('/api/settings/diagnostics');
    expect(res.status).toBe(200);
    expect(res.headers.get('x-api-version')).toBe('1');
    expect(res.body.generated_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(res.body.panel).toMatchObject({
      version: expect.any(String),
      node_version: process.version,
      platform: process.platform,
      arch: process.arch,
      uptime_seconds: expect.any(Number),
      schema_version: expect.any(Number),
      db_size_bytes: expect.any(Number),
    });
    expect(res.body.counts).toMatchObject({
      servers_local: expect.any(Number),
      servers_remote: expect.any(Number),
      bridges: expect.any(Number),
      subscribers_active: expect.any(Number),
      subscribers_archived: expect.any(Number),
      uptime_monitors: expect.any(Number),
      plugins_installed: expect.any(Number),
      plugins_enabled: expect.any(Number),
    });
    expect(res.body.plugins).toContainEqual({ id: 'diagnostics-test', version: '1.2.3', enabled: true });
    expect(res.body.features).toMatchObject({
      https_active: expect.any(Boolean),
      backup_enabled: expect.any(Boolean),
      backup_provider: expect.any(String),
      probes_enabled: expect.any(Boolean),
      status_page_enabled: expect.any(Boolean),
      migration_paused: expect.any(Boolean),
    });
    expect(Array.isArray(res.body.recent_warnings)).toBe(true);
    expect(res.body.recent_warnings.some((event: any) => event.type === 'auth.login_failed')).toBe(false);

    const warning = res.body.recent_warnings.find((event: any) => event.type === 'server.warning');
    expect(warning.message).toContain('Bearer ***');
    expect(warning.message).toContain('sub_***');
    expect(warning.message).toContain('dpk_***');

    const raw = JSON.stringify(res.body);
    for (const secret of [
      SSH_SECRET,
      SUBSCRIBER_SECRET,
      PROVIDER_SECRET,
      CF_SECRET,
      TELEGRAM_SECRET,
      RECOVERY_SECRET,
      MANIFEST_SECRET,
      'abcdef1234567890abcdef',
      'sub_live_secret_token_123',
      'dpk_plugin_secret_123',
    ]) {
      expect(raw).not.toContain(secret);
    }
    for (const forbiddenKey of [
      'ssh_password',
      'ssh_key',
      'password_hash',
      'cf_token',
      'bot_token',
      'client_private_key',
      'server_private_key',
      'client_uuid',
      'recovery_key',
      'manifest_json',
    ]) {
      expect(raw).not.toContain(`"${forbiddenKey}"`);
    }
  });

  it('закрывает диагностику для гостя и оператора', async () => {
    expect((await requestAs('/api/settings/diagnostics', guestToken)).status).toBe(403);
    expect((await requestAs('/api/settings/diagnostics', operatorToken)).status).toBe(403);
  });

  it('показывает фактическое хранилище копий, а не только Google и Яндекс', async () => {
    const previousProvider = db.prepare("SELECT value FROM settings WHERE key = 'backup_provider'").get() as { value: string } | undefined;
    const previousEnabled = db.prepare("SELECT value FROM settings WHERE key = 'backup_enabled'").get() as { value: string } | undefined;
    setSetting('backup_provider', 's3');
    setSetting('backup_enabled', '1');
    try {
      const res = await admin.api('/api/settings/diagnostics');
      expect(res.status).toBe(200);
      expect(res.body.features.backup_provider).toBe('s3');
      expect(res.body.features.backup_enabled).toBe(true);
    } finally {
      setSetting('backup_provider', previousProvider?.value ?? null);
      setSetting('backup_enabled', previousEnabled?.value ?? null);
    }
  });

  it('возвращает статистику БД и выполняет обслуживание только для администратора', async () => {
    const statsRes = await admin.api('/api/settings/db/stats');
    expect(statsRes.status).toBe(200);
    expect(statsRes.body).toMatchObject({
      schema_version: expect.any(Number),
      page_count: expect.any(Number),
      freelist_count: expect.any(Number),
    });

    const maintRes = await admin.api('/api/settings/db/maintenance', 'POST');
    expect(maintRes.status).toBe(200);
    expect(maintRes.body.ok).toBe(true);
    expect(maintRes.body.stats.schema_version).toBe(statsRes.body.schema_version);

    expect((await requestAs('/api/settings/db/stats', guestToken)).status).toBe(403);
    expect((await requestAs('/api/settings/db/stats', operatorToken)).status).toBe(403);
  });
});
