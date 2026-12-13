import crypto from 'node:crypto';
import { getSetting, setSetting } from '../db/index.js';
import { decryptSecret, encryptSecret } from './secrets.service.js';
import { MigrationService } from './migration.service.js';
import { TelegramService } from './telegram.service.js';
import { assertSafeOutboundUrl } from '../utils/outbound-fetch.js';

function isLoopbackHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return host === 'localhost' || host === '::1' || host.startsWith('127.');
}

export type NotificationLevel = 'info' | 'warning' | 'error';

export interface NotificationPayload {
  message: string;
  title?: string;
  level?: NotificationLevel;
  source?: string;
  dedupeKey?: string;
  dedupeTtlMs?: number;
  bypassQuietHours?: boolean;
}

export interface NotificationSettings {
  webhook_enabled: boolean;
  webhook_url_saved: boolean;
  webhook_secret_saved: boolean;
  quiet_hours_enabled: boolean;
  quiet_start_hour: number;
  quiet_end_hour: number;
}

export interface NotificationResult {
  delivered: boolean;
  skipped?: 'paused' | 'deduped' | 'quiet_hours';
  channels: {
    telegram: boolean;
    webhook: boolean;
  };
}

const DEFAULT_DEDUPE_TTL_MS = 30 * 60_000;
const MAX_DEDUPE_ENTRIES = 1000;
const WEBHOOK_TIMEOUT_MS = 10_000;

function parseHour(raw: string | null, fallback: number): number {
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 && n <= 23 ? n : fallback;
}

export function isWithinQuietHours(hourUtc: number, startHour: number, endHour: number): boolean {
  if (startHour === endHour) return false;
  if (startHour < endHour) return hourUtc >= startHour && hourUtc < endHour;
  return hourUtc >= startHour || hourUtc < endHour;
}

export class NotificationService {
  private static dedupeCache = new Map<string, number>();

  static resetDedupeCache(): void {
    this.dedupeCache.clear();
  }

  static getSettings(): NotificationSettings {
    return {
      webhook_enabled: getSetting('notify_webhook_enabled') === '1',
      webhook_url_saved: Boolean(getSetting('notify_webhook_url')),
      webhook_secret_saved: Boolean(getSetting('notify_webhook_secret')),
      quiet_hours_enabled: getSetting('notify_quiet_enabled') === '1',
      quiet_start_hour: parseHour(getSetting('notify_quiet_start_hour'), 23),
      quiet_end_hour: parseHour(getSetting('notify_quiet_end_hour'), 7),
    };
  }

  static saveSettings(input: {
    webhook_enabled: boolean;
    webhook_url?: string;
    webhook_secret?: string;
    quiet_hours_enabled: boolean;
    quiet_start_hour: number;
    quiet_end_hour: number;
  }): NotificationSettings {
    setSetting('notify_webhook_enabled', input.webhook_enabled ? '1' : '0');
    setSetting('notify_quiet_enabled', input.quiet_hours_enabled ? '1' : '0');
    setSetting('notify_quiet_start_hour', String(input.quiet_start_hour));
    setSetting('notify_quiet_end_hour', String(input.quiet_end_hour));
    if (input.webhook_url !== undefined) {
      const trimmed = input.webhook_url.trim();
      setSetting('notify_webhook_url', encryptSecret(trimmed || null));
    }
    if (input.webhook_secret !== undefined) {
      const trimmed = input.webhook_secret.trim();
      setSetting('notify_webhook_secret', encryptSecret(trimmed || null));
    }
    return this.getSettings();
  }

  private static checkAndRecordDedupe(key: string, ttlMs: number, now: number): boolean {
    const expiresAt = this.dedupeCache.get(key);
    if (expiresAt !== undefined && expiresAt > now) return true;
    if (this.dedupeCache.size >= MAX_DEDUPE_ENTRIES) {
      for (const [k, exp] of this.dedupeCache.entries()) {
        if (exp <= now) this.dedupeCache.delete(k);
      }
      while (this.dedupeCache.size >= MAX_DEDUPE_ENTRIES) {
        const oldest = this.dedupeCache.keys().next().value;
        if (oldest === undefined) break;
        this.dedupeCache.delete(oldest);
      }
    }
    this.dedupeCache.set(key, now + ttlMs);
    return false;
  }

  static async sendWebhook(
    url: string,
    secret: string | null,
    payload: { source: string; level: NotificationLevel; title: string | null; message: string; timestamp: string },
  ): Promise<{ success: boolean; message: string }> {
    try {
      const parsed = new URL(url);
      const allowLoopback = isLoopbackHost(parsed.hostname) || process.env.VITEST === 'true' || process.env.NODE_ENV === 'test';
      await assertSafeOutboundUrl(url, { allowHttp: allowLoopback, allowLoopback, allowPrivate: false });

      const body = JSON.stringify(payload);
      const headers: Record<string, string> = {
        'content-type': 'application/json',
        'user-agent': 'DementiaPanel-Notify/1',
      };
      if (secret) {
        const sig = crypto.createHmac('sha256', secret).update(body).digest('hex');
        headers['x-dementia-signature'] = `sha256=${sig}`;
      }

      const response = await fetch(url, {
        method: 'POST',
        headers,
        body,
        redirect: 'error',
        signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
      });
      if (!response.ok) {
        return { success: false, message: `Webhook ответил HTTP ${response.status}` };
      }
      return { success: true, message: 'Уведомление отправлено на webhook' };
    } catch (err) {
      return {
        success: false,
        message: err instanceof Error ? err.message : 'Сетевая ошибка при отправке webhook',
      };
    }
  }

  static async testWebhook(input?: { webhook_url?: string; webhook_secret?: string }): Promise<{ success: boolean; message: string }> {
    const url = input?.webhook_url !== undefined
      ? input.webhook_url.trim()
      : (decryptSecret(getSetting('notify_webhook_url')) ?? '').trim();
    if (!url) return { success: false, message: 'Укажите URL webhook' };
    const secret = input?.webhook_secret !== undefined
      ? (input.webhook_secret.trim() || null)
      : (decryptSecret(getSetting('notify_webhook_secret'))?.trim() || null);
    return this.sendWebhook(url, secret, {
      source: 'panel',
      level: 'info',
      title: 'Dementia Panel',
      message: 'Dementia Panel: проверка webhook-уведомлений',
      timestamp: new Date().toISOString(),
    });
  }

  static async notify(payload: NotificationPayload, now = new Date()): Promise<NotificationResult> {
    if (MigrationService.isBackgroundPaused()) {
      return { delivered: false, skipped: 'paused', channels: { telegram: false, webhook: false } };
    }

    const level: NotificationLevel = payload.level ?? 'info';
    const settings = this.getSettings();
    const bypassQuiet = payload.bypassQuietHours ?? level === 'error';
    if (
      settings.quiet_hours_enabled &&
      !bypassQuiet &&
      isWithinQuietHours(now.getUTCHours(), settings.quiet_start_hour, settings.quiet_end_hour)
    ) {
      return { delivered: false, skipped: 'quiet_hours', channels: { telegram: false, webhook: false } };
    }

    const dedupeKey = payload.dedupeKey?.trim();
    if (dedupeKey) {
      const ttl = Math.max(1000, Number(payload.dedupeTtlMs) || DEFAULT_DEDUPE_TTL_MS);
      if (this.checkAndRecordDedupe(dedupeKey, ttl, now.getTime())) {
        return { delivered: false, skipped: 'deduped', channels: { telegram: false, webhook: false } };
      }
    }

    const title = payload.title?.trim() || null;
    const text = title ? `${title}\n${payload.message}` : payload.message;
    const webhookUrl = settings.webhook_enabled ? (decryptSecret(getSetting('notify_webhook_url')) ?? '').trim() : '';
    const webhookSecret = settings.webhook_enabled ? (decryptSecret(getSetting('notify_webhook_secret'))?.trim() || null) : null;

    const [telegramOk, webhookRes] = await Promise.all([
      TelegramService.notify(text),
      webhookUrl
        ? this.sendWebhook(webhookUrl, webhookSecret, {
            source: payload.source?.trim() || 'panel',
            level,
            title,
            message: payload.message,
            timestamp: now.toISOString(),
          })
        : Promise.resolve({ success: false, message: '' }),
    ]);

    return {
      delivered: telegramOk || webhookRes.success,
      channels: {
        telegram: telegramOk,
        webhook: webhookRes.success,
      },
    };
  }
}
