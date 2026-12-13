import React, { useEffect, useState } from 'react';
import { Bell, Loader2, Save, Send } from 'lucide-react';
import type { NotificationSettings } from '../types';
import { api } from '../api';

const inputClass =
  'w-full bg-paper border border-line rounded-xl px-3.5 py-2 text-ink placeholder-faint focus:outline-none focus:border-brand transition text-sm';

export const NotificationsCard: React.FC = () => {
  const [settings, setSettings] = useState<NotificationSettings | null>(null);
  const [webhookUrl, setWebhookUrl] = useState('');
  const [webhookSecret, setWebhookSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    api.getNotificationSettings()
      .then(setSettings)
      .catch((err) => setMessage({ ok: false, text: err.message }));
  }, []);

  if (!settings) return null;

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      const saved = await api.saveNotificationSettings({
        webhook_enabled: settings.webhook_enabled,
        ...(webhookUrl.trim() ? { webhook_url: webhookUrl.trim() } : {}),
        ...(webhookSecret.trim() ? { webhook_secret: webhookSecret.trim() } : {}),
        quiet_hours_enabled: settings.quiet_hours_enabled,
        quiet_start_hour: settings.quiet_start_hour,
        quiet_end_hour: settings.quiet_end_hour,
      });
      setSettings(saved);
      setWebhookUrl('');
      setWebhookSecret('');
      setMessage({ ok: true, text: 'Настройки уведомлений сохранены' });
    } catch (err: any) {
      setMessage({ ok: false, text: err.message });
    } finally {
      setBusy(false);
    }
  };

  const testWebhook = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const res = await api.testNotificationWebhook({
        ...(webhookUrl.trim() ? { webhook_url: webhookUrl.trim() } : {}),
        ...(webhookSecret.trim() ? { webhook_secret: webhookSecret.trim() } : {}),
      });
      setMessage({ ok: res.success, text: res.message });
    } catch (err: any) {
      setMessage({ ok: false, text: err.message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={save} className="bg-card border border-line rounded-2xl p-6 space-y-4">
      <div className="flex items-center gap-2">
        <Bell className="w-5 h-5 text-info" />
        <div>
          <h3 className="text-base font-semibold text-ink">Уведомления: Webhook и тихие часы</h3>
          <p className="text-xs text-muted">Дополнительный канал доставки рядом с Telegram (Discord, ntfy, свой сервер) и ночная пауза для некритичных событий</p>
        </div>
      </div>

      {message && (
        <div className={`p-3 rounded-xl border border-line text-xs ${message.ok ? 'bg-ok-soft text-ok' : 'bg-bad-soft text-bad'}`}>
          {message.text}
        </div>
      )}

      <label className="flex items-center gap-2 text-sm text-ink">
        <input
          type="checkbox"
          checked={settings.webhook_enabled}
          onChange={(e) => setSettings({ ...settings, webhook_enabled: e.target.checked })}
        />
        Отправлять уведомления на HTTPS Webhook
      </label>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <div>
          <label className="block text-xs text-muted mb-1" htmlFor="notify-webhook-url">
            URL Webhook{settings.webhook_url_saved ? ' (сохранён)' : ''}
          </label>
          <input
            id="notify-webhook-url"
            value={webhookUrl}
            onChange={(e) => setWebhookUrl(e.target.value)}
            placeholder={settings.webhook_url_saved ? 'Оставьте пустым, чтобы не менять' : 'https://example.com/webhook'}
            className={`${inputClass} font-mono`}
          />
        </div>
        <div>
          <label className="block text-xs text-muted mb-1" htmlFor="notify-webhook-secret">
            Секрет подписи HMAC (необязательно){settings.webhook_secret_saved ? ' · сохранён' : ''}
          </label>
          <input
            id="notify-webhook-secret"
            type="password"
            value={webhookSecret}
            onChange={(e) => setWebhookSecret(e.target.value)}
            placeholder={settings.webhook_secret_saved ? '••••••••' : 'Для заголовка X-Dementia-Signature'}
            className={`${inputClass} font-mono`}
          />
        </div>
      </div>

      <div className="border-t border-line pt-4 space-y-3">
        <label className="flex items-center gap-2 text-sm text-ink">
          <input
            type="checkbox"
            checked={settings.quiet_hours_enabled}
            onChange={(e) => setSettings({ ...settings, quiet_hours_enabled: e.target.checked })}
          />
          Включить тихие часы (UTC) — критические ошибки всё равно придут
        </label>
        {settings.quiet_hours_enabled && (
          <div className="grid grid-cols-2 max-w-xs gap-3">
            <label className="text-xs text-muted">
              С (час UTC)
              <input
                type="number"
                min={0}
                max={23}
                value={settings.quiet_start_hour}
                onChange={(e) => setSettings({ ...settings, quiet_start_hour: Number(e.target.value) })}
                className={`${inputClass} mt-1 font-mono`}
              />
            </label>
            <label className="text-xs text-muted">
              До (час UTC)
              <input
                type="number"
                min={0}
                max={23}
                value={settings.quiet_end_hour}
                onChange={(e) => setSettings({ ...settings, quiet_end_hour: Number(e.target.value) })}
                className={`${inputClass} mt-1 font-mono`}
              />
            </label>
          </div>
        )}
      </div>

      <div className="flex flex-wrap justify-end gap-2">
        <button
          type="button"
          disabled={busy || (!settings.webhook_url_saved && !webhookUrl.trim())}
          onClick={() => void testWebhook()}
          className="flex items-center gap-2 px-4 py-2 rounded-lg btn-press bg-paper border border-line text-ink text-sm disabled:opacity-50"
        >
          <Send className="w-4 h-4" />
          <span>Проверить</span>
        </button>
        <button
          type="submit"
          disabled={busy}
          className="flex items-center gap-2 px-5 py-2 rounded-lg btn-press bg-brand text-on-accent text-sm font-bold disabled:opacity-50"
        >
          {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
          <span>Сохранить</span>
        </button>
      </div>
    </form>
  );
};
