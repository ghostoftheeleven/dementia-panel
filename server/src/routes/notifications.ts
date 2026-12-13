import { Router } from 'express';
import { requireAuth } from '../middleware/auth.middleware.js';
import { NotificationService } from '../services/notification.service.js';
import { asyncHandler, HttpError } from '../utils/http.js';

export const notificationsRouter = Router();
notificationsRouter.use(requireAuth);

function validateHour(value: unknown, label: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || n > 23) {
    throw new HttpError(400, `${label} должен быть целым числом от 0 до 23`);
  }
  return n;
}

notificationsRouter.get('/settings', (_req, res) => {
  res.json({ settings: NotificationService.getSettings() });
});

notificationsRouter.put('/settings', (req, res) => {
  const body = req.body ?? {};
  if (typeof body.webhook_enabled !== 'boolean' || typeof body.quiet_hours_enabled !== 'boolean') {
    throw new HttpError(400, 'Некорректные настройки уведомлений');
  }
  const quietStart = validateHour(body.quiet_start_hour ?? 23, 'Час начала тихих часов');
  const quietEnd = validateHour(body.quiet_end_hour ?? 7, 'Час окончания тихих часов');
  if (body.webhook_url !== undefined) {
    if (typeof body.webhook_url !== 'string' || body.webhook_url.length > 2048) {
      throw new HttpError(400, 'Некорректный URL webhook');
    }
    const trimmed = body.webhook_url.trim();
    if (trimmed) {
      let parsed: URL;
      try {
        parsed = new URL(trimmed);
      } catch {
        throw new HttpError(400, 'Некорректный URL webhook');
      }
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        throw new HttpError(400, 'URL webhook должен начинаться с https://');
      }
    }
  }
  if (body.webhook_secret !== undefined && (typeof body.webhook_secret !== 'string' || body.webhook_secret.length > 512)) {
    throw new HttpError(400, 'Некорректный секрет webhook');
  }

  const settings = NotificationService.saveSettings({
    webhook_enabled: body.webhook_enabled,
    webhook_url: body.webhook_url,
    webhook_secret: body.webhook_secret,
    quiet_hours_enabled: body.quiet_hours_enabled,
    quiet_start_hour: quietStart,
    quiet_end_hour: quietEnd,
  });
  res.json({ settings });
});

notificationsRouter.post('/test-webhook', asyncHandler(async (req, res) => {
  const body = req.body ?? {};
  if (body.webhook_url !== undefined && typeof body.webhook_url !== 'string') {
    throw new HttpError(400, 'Некорректный URL webhook');
  }
  if (body.webhook_secret !== undefined && typeof body.webhook_secret !== 'string') {
    throw new HttpError(400, 'Некорректный секрет webhook');
  }
  const result = await NotificationService.testWebhook({
    webhook_url: body.webhook_url,
    webhook_secret: body.webhook_secret,
  });
  res.status(result.success ? 200 : 400).json(result);
}));
