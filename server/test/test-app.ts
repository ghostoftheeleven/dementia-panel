import http from 'node:http';
import express from 'express';
import { authRouter } from '../src/routes/auth.js';
import { agentRouter, hostsRouter } from '../src/routes/agents.js';
import { serversRouter } from '../src/routes/servers.js';
import { clientsRouter } from '../src/routes/clients.js';
import { subscribersRouter } from '../src/routes/subscribers.js';
import { subscriptionRouter } from '../src/routes/subscription.js';
import { securityRouter } from '../src/routes/security.js';
import { settingsRouter } from '../src/routes/settings.js';
import { subscriptionSettingsRouter } from '../src/routes/subscription-settings.js';
import { federationRouter } from '../src/routes/federation.js';
import { partnersRouter } from '../src/routes/partners.js';
import { remotePanelsRouter } from '../src/routes/remote-panels.js';
import { versionRouter } from '../src/routes/version.js';
import { migrationRouter } from '../src/routes/migration.js';
import { probesRouter } from '../src/routes/probes.js';
import { bridgesRouter } from '../src/routes/bridges.js';
import { eventsRouter } from '../src/routes/events.js';
import { overviewRouter } from '../src/routes/overview.js';
import { telegramRouter } from '../src/routes/telegram.js';
import { notificationsRouter } from '../src/routes/notifications.js';
import { apiKeysRouter } from '../src/routes/api-keys.js';
import { backupsRouter } from '../src/routes/backups.js';
import { nodeUpdatesRouter } from '../src/routes/node-updates.js';
import { providersRouter } from '../src/routes/providers.js';
import { uptimeRouter } from '../src/routes/uptime.js';
import { metricsRouter } from '../src/routes/metrics.js';
import { UptimeService } from '../src/services/uptime.service.js';
import { pluginsRouter } from '../src/routes/plugins.js';
import { PluginRuntime } from '../src/services/plugin-runtime.service.js';
import { migrationGuard, subscriptionFreeze } from '../src/middleware/migration-guard.js';
import { requireAuth } from '../src/middleware/auth.middleware.js';
import { errorHandler } from '../src/middleware/error-handler.js';
import { jsonBody } from '../src/middleware/json-body.js';
import { securityHeaders } from '../src/middleware/security-headers.js';
import { cloudflareClientIp } from '../src/middleware/cloudflare.js';

export function createTestApp() {
  const app = express();
  app.use(securityHeaders);
  app.use(cloudflareClientIp);
  app.use(jsonBody);

  // Public subscription
  app.use('/sub', subscriptionFreeze, subscriptionRouter);

  // Блокировка изменений во время переноса панели
  app.use('/api', migrationGuard);
  app.use('/api/agent', agentRouter);

  // Federation API
  app.use('/api/federation/v1', federationRouter);

  // Auth routes
  app.use('/api/auth', authRouter);

  // Перенос панели на другой сервер
  app.use('/api/migration', migrationRouter);

  // Публичная статус-страница Uptime-мониторинга
  app.get('/api/uptime/public', (_req, res) => {
    const status = UptimeService.getPublicStatus();
    if (!status) return res.status(404).json({ error: 'Публичная статус-страница отключена' });
    res.json(status);
  });

  // Клиентские ESM-бандлы установленных плагинов
  app.get('/plugin-assets/:id/client.mjs', (req, res) => {
    const filePath = PluginRuntime.getClientBundlePath(String(req.params.id));
    if (!filePath) return res.status(404).type('text/plain').send('Plugin client bundle not found');
    res.setHeader('Cache-Control', 'no-cache');
    res.type('application/javascript; charset=utf-8').sendFile(filePath);
  });

  // Protected Admin API Routes
  const protectedApi = express.Router();
  protectedApi.use(requireAuth);
  protectedApi.use('/hosts', hostsRouter);
  protectedApi.use('/servers', serversRouter);
  protectedApi.use('/subscribers', subscribersRouter);
  protectedApi.use('/security', securityRouter);
  protectedApi.use('/settings', settingsRouter);
  protectedApi.use('/subscription-settings', subscriptionSettingsRouter);
  protectedApi.use('/partners', partnersRouter);
  protectedApi.use('/remote-panels', remotePanelsRouter);
  protectedApi.use('/probes', probesRouter);
  protectedApi.use('/bridges', bridgesRouter);
  protectedApi.use('/events', eventsRouter);
  protectedApi.use('/overview', overviewRouter);
  protectedApi.use('/telegram', telegramRouter);
  protectedApi.use('/notifications', notificationsRouter);
  protectedApi.use('/api-keys', apiKeysRouter);
  protectedApi.use('/backups', backupsRouter);
  protectedApi.use('/node-updates', nodeUpdatesRouter);
  protectedApi.use('/providers', providersRouter);
  protectedApi.use('/uptime', uptimeRouter);
  protectedApi.use('/metrics', metricsRouter);
  protectedApi.use('/version', versionRouter);
  protectedApi.use('/plugins', pluginsRouter);
  protectedApi.use('/p', PluginRuntime.router());
  protectedApi.use('/', clientsRouter);
  app.use('/api', protectedApi);

  // Тот же обработчик ошибок, что и в index.ts
  app.use(errorHandler);

  return app;
}

export async function startTestServer() {
  const app = createTestApp();
  const server = http.createServer(app);

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });

  const address = server.address() as import('node:net').AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;

  const request = async (path: string, options: RequestInit = {}) => {
    const url = path.startsWith('http') ? path : `${baseUrl}${path}`;
    return fetch(url, options);
  };

  const close = () =>
    new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });

  return { server, baseUrl, request, close };
}
