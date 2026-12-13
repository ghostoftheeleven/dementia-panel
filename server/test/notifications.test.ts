import crypto from 'node:crypto';
import http from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { initDatabase } from '../src/db/index.js';
import { createAdminApi, type TestEnv } from './helpers/api.js';
import { startTestServer } from './test-app.js';
import { NotificationService, isWithinQuietHours } from '../src/services/notification.service.js';

describe('NotificationService и /api/notifications', () => {
  let env: TestEnv;
  let admin: ReturnType<typeof createAdminApi>;
  let webhookServer: http.Server;
  let webhookUrl = '';
  let received: { body: string; signature: string | undefined }[] = [];

  beforeAll(async () => {
    initDatabase();
    env = await startTestServer();
    admin = createAdminApi(env, 'notifyadmin');
    webhookServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        received.push({
          body: Buffer.concat(chunks).toString('utf8'),
          signature: req.headers['x-dementia-signature'] as string | undefined,
        });
        res.statusCode = 200;
        res.end('ok');
      });
    });
    await new Promise<void>((resolve) => webhookServer.listen(0, '127.0.0.1', resolve));
    const addr = webhookServer.address() as { port: number };
    webhookUrl = `http://127.0.0.1:${addr.port}/hook`;
  });

  beforeEach(() => {
    NotificationService.resetDedupeCache();
    received = [];
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => webhookServer.close(() => resolve()));
    await env.close();
  });

  it('сохраняет настройки webhook (секреты не отдаются), отправляет HMAC-подписанный POST и дедуплицирует', async () => {
    const secret = 'my-super-webhook-secret';
    const save = await admin.api('/api/notifications/settings', 'PUT', {
      webhook_enabled: true,
      webhook_url: webhookUrl,
      webhook_secret: secret,
      quiet_hours_enabled: false,
      quiet_start_hour: 23,
      quiet_end_hour: 7,
    });
    expect(save.status).toBe(200);
    expect(save.body.settings).toEqual({
      webhook_enabled: true,
      webhook_url_saved: true,
      webhook_secret_saved: true,
      quiet_hours_enabled: false,
      quiet_start_hour: 23,
      quiet_end_hour: 7,
    });
    expect(JSON.stringify(save.body)).not.toContain(webhookUrl);
    expect(JSON.stringify(save.body)).not.toContain(secret);

    const first = await NotificationService.notify({
      source: 'plugin:sirena',
      level: 'warning',
      title: 'Sirena',
      message: 'Brute force detected',
      dedupeKey: 'sirena:bf:1',
      dedupeTtlMs: 60_000,
    });
    expect(first.delivered).toBe(true);
    expect(first.channels.webhook).toBe(true);
    expect(received).toHaveLength(1);

    const expectedSig = `sha256=${crypto.createHmac('sha256', secret).update(received[0].body).digest('hex')}`;
    expect(received[0].signature).toBe(expectedSig);
    expect(JSON.parse(received[0].body)).toMatchObject({
      source: 'plugin:sirena',
      level: 'warning',
      title: 'Sirena',
      message: 'Brute force detected',
    });

    const second = await NotificationService.notify({
      source: 'plugin:sirena',
      level: 'warning',
      message: 'Brute force detected',
      dedupeKey: 'sirena:bf:1',
      dedupeTtlMs: 60_000,
    });
    expect(second.delivered).toBe(false);
    expect(second.skipped).toBe('deduped');
    expect(received).toHaveLength(1);
  });

  it('учитывает тихие часы для info/warning и пропускает error сквозь тихие часы', async () => {
    expect(isWithinQuietHours(23, 23, 7)).toBe(true);
    expect(isWithinQuietHours(3, 23, 7)).toBe(true);
    expect(isWithinQuietHours(7, 23, 7)).toBe(false);
    expect(isWithinQuietHours(12, 23, 7)).toBe(false);

    NotificationService.saveSettings({
      webhook_enabled: true,
      webhook_url: webhookUrl,
      quiet_hours_enabled: true,
      quiet_start_hour: 22,
      quiet_end_hour: 8,
    });

    const night = new Date('2026-12-13T02:00:00Z');
    const infoRes = await NotificationService.notify({ level: 'info', message: 'Ночное info' }, night);
    expect(infoRes.delivered).toBe(false);
    expect(infoRes.skipped).toBe('quiet_hours');
    expect(received).toHaveLength(0);

    const errRes = await NotificationService.notify({ level: 'error', message: 'Критическая ошибка' }, night);
    expect(errRes.delivered).toBe(true);
    expect(received).toHaveLength(1);
  });
});
