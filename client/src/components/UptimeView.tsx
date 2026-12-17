import { MonitorHistory } from './MonitorHistory';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  CalendarClock,
  Copy,
  ExternalLink,
  FileJson,
  Globe,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Rss,
  Server as ServerIcon,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '../api';
import type { Server, UptimeMonitor, UptimeMonitorInput, UptimeMonitorType, UptimeSettings } from '../types';
import { StatusAnnouncementsCard } from './StatusAnnouncementsCard';
import { UptimeIncidents } from './UptimeIncidents';
import { UptimeMaintenanceModal } from './UptimeMaintenanceModal';
import { UptimeMaintenanceStatus } from './UptimeMaintenanceStatus';
import { ModalShell } from './ui/Modal';
import { useFeedback } from './ui/feedback-context';

interface UptimeViewProps {
  servers: Server[];
  readOnly?: boolean;
}

const STATUS_BADGE: Record<UptimeMonitor['status'], { label: string; cls: string }> = {
  up: { label: 'Доступен', cls: 'bg-ok-soft text-ok' },
  down: { label: 'Недоступен', cls: 'bg-bad-soft text-bad' },
  pending: { label: 'Ожидает', cls: 'bg-soft text-muted' },
};

const TYPE_LABEL: Record<UptimeMonitorType, string> = {
  http: 'HTTP(S)',
  tcp: 'TCP',
  dns: 'DNS',
};

const EMPTY_FORM: UptimeMonitorInput = {
  name: '',
  component_group: null,
  type: 'http',
  target: 'https://',
  port: null,
  interval_sec: 60,
  timeout_ms: 10000,
  expected_status: 200,
  keyword: '',
  check_ssl: true,
  server_id: null,
  notify_telegram: true,
  enabled: true,
};

export const UptimeView: React.FC<UptimeViewProps> = ({ servers, readOnly = false }) => {
  const { toast, confirm } = useFeedback();
  const [monitors, setMonitors] = useState<UptimeMonitor[]>([]);
  const [settings, setSettings] = useState<UptimeSettings>({
    status_page_enabled: false,
    status_page_title: 'Статус сервисов',
  });
  const [loading, setLoading] = useState(true);
  const [checkingId, setCheckingId] = useState<number | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<UptimeMonitor | null>(null);
  const [form, setForm] = useState<UptimeMonitorInput>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);
  const [maintenanceMonitor, setMaintenanceMonitor] = useState<UptimeMonitor | null>(null);
  const [cancelingMaintenanceId, setCancelingMaintenanceId] = useState<number | null>(null);
  const mountedRef = useRef(false);
  const inFlightRef = useRef(false);

  const load = useCallback(async () => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    try {
      const data = await api.getUptime();
      if (!mountedRef.current) return;
      setMonitors(data.monitors);
      setSettings(data.settings);
    } catch (err) {
      if (mountedRef.current) toast(err instanceof Error ? err.message : 'Не удалось загрузить мониторинг', 'error');
    } finally {
      inFlightRef.current = false;
      if (mountedRef.current) setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    mountedRef.current = true;
    void Promise.resolve().then(() => { if (mountedRef.current) void load(); });
    const timer = window.setInterval(() => {
      void load();
    }, 15000);
    return () => {
      mountedRef.current = false;
      window.clearInterval(timer);
    };
  }, [load]);

  const openCreate = (preset?: Partial<UptimeMonitorInput>) => {
    setEditing(null);
    setForm({ ...EMPTY_FORM, ...preset });
    setModalOpen(true);
  };

  const openEdit = (m: UptimeMonitor) => {
    setEditing(m);
    setForm({
      name: m.name,
      component_group: m.component_group ?? null,
      type: m.type,
      target: m.target,
      port: m.port,
      interval_sec: m.interval_sec,
      timeout_ms: m.timeout_ms,
      expected_status: m.expected_status,
      keyword: m.keyword ?? '',
      check_ssl: Boolean(m.check_ssl),
      server_id: m.server_id,
      notify_telegram: Boolean(m.notify_telegram),
      enabled: Boolean(m.enabled),
    });
    setModalOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const payload: UptimeMonitorInput = {
        ...form,
        port: form.type === 'tcp' ? Number(form.port) : null,
        keyword: form.type === 'http' && form.keyword?.trim() ? form.keyword.trim() : null,
        component_group: form.component_group?.trim() ? form.component_group.trim() : null,
      };
      if (editing) {
        const updated = await api.updateUptimeMonitor(editing.id, payload);
        setMonitors((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
        toast('Проверка обновлена', 'success');
      } else {
        const created = await api.createUptimeMonitor(payload);
        setMonitors((prev) => [...prev, created]);
        toast('Проверка добавлена', 'success');
        void api.checkUptimeMonitor(created.id).then((checked) => {
          setMonitors((prev) => prev.map((item) => (item.id === checked.id ? checked : item)));
        }).catch(() => {});
      }
      setModalOpen(false);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Не удалось сохранить проверку', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleCheck = async (m: UptimeMonitor) => {
    setCheckingId(m.id);
    try {
      const updated = await api.checkUptimeMonitor(m.id);
      setMonitors((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
      toast(
        updated.status === 'up'
          ? `«${m.name}» доступен (${updated.last_latency_ms ?? 0} мс)`
          : `«${m.name}» недоступен`,
        updated.status === 'up' ? 'success' : 'error',
      );
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Ошибка проверки', 'error');
    } finally {
      setCheckingId(null);
    }
  };

  const handleToggleEnabled = async (m: UptimeMonitor) => {
    try {
      const updated = await api.updateUptimeMonitor(m.id, { enabled: !m.enabled });
      setMonitors((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Не удалось изменить состояние', 'error');
    }
  };

  const handleDelete = async (m: UptimeMonitor) => {
    const ok = await confirm({
      title: `Удалить проверку «${m.name}»?`,
      message: 'История замеров будет удалена. Настройки можно восстановить из корзины в течение 30 дней.',
      confirmLabel: 'Удалить',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.deleteUptimeMonitor(m.id);
      setMonitors((prev) => prev.filter((item) => item.id !== m.id));
      toast('Проверка удалена', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Не удалось удалить проверку', 'error');
    }
  };

  const replaceMonitor = useCallback((updated: UptimeMonitor) => {
    setMonitors((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
  }, []);

  const handleMaintenanceSaved = (updated: UptimeMonitor) => {
    replaceMonitor(updated);
    setMaintenanceMonitor(null);
  };

  const handleCancelMaintenance = async (m: UptimeMonitor) => {
    const ok = await confirm({
      title: `Отменить обслуживание «${m.name}»?`,
      message: 'Проверки продолжатся в обычном режиме, а уведомления Telegram снова будут отправляться при сбоях.',
      confirmLabel: 'Отменить обслуживание',
    });
    if (!ok) return;
    setCancelingMaintenanceId(m.id);
    try {
      const updated = await api.cancelUptimeMaintenance(m.id);
      replaceMonitor(updated);
      toast('Обслуживание отменено', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Не удалось отменить обслуживание', 'error');
    } finally {
      setCancelingMaintenanceId(null);
    }
  };

  const handleToggleStatusPage = async () => {
    setSavingSettings(true);
    try {
      const next = await api.saveUptimeSettings({ status_page_enabled: !settings.status_page_enabled });
      setSettings(next);
      toast(next.status_page_enabled ? 'Публичная статус-страница включена' : 'Публичная статус-страница отключена', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Не удалось сохранить настройки', 'error');
    } finally {
      setSavingSettings(false);
    }
  };

  const copyPublicUrl = async () => {
    const url = `${window.location.origin}/api/uptime/public`;
    try {
      await navigator.clipboard.writeText(url);
      toast('Ссылка на публичный статус JSON скопирована', 'success');
    } catch {
      toast(url, 'info');
    }
  };

  const upCount = monitors.filter((m) => m.status === 'up').length;
  const downCount = monitors.filter((m) => m.status === 'down').length;
  const uptimes = monitors.map((m) => m.uptime_24h).filter((v): v is number => v !== null);
  const avgUptime24h = uptimes.length > 0 ? Math.round((uptimes.reduce((a, b) => a + b, 0) / uptimes.length) * 100) / 100 : null;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-ink">Мониторинг доступности</h2>
          <p className="text-xs text-muted mt-0.5">
            Встроенная проверка HTTP(S), TCP-портов, DNS и сроков SSL-сертификатов с уведомлениями в Telegram.
          </p>
        </div>
        {!readOnly && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => openCreate()}
              className="inline-flex items-center gap-1.5 bg-brand text-on-accent text-xs font-semibold px-3.5 py-2 rounded-lg btn-press"
            >
              <Plus className="w-4 h-4" />
              <span>Добавить проверку</span>
            </button>
          </div>
        )}
      </div>

      {!readOnly && <MonitorHistory reload={load} />}
      {/* Сводка */}
      {loading ? (
        <div className="bg-card border border-line rounded-xl p-8 text-center text-xs text-muted">Загрузка проверок…</div>
      ) : monitors.length === 0 ? (
        <div className="bg-card border border-line rounded-xl p-8 text-center space-y-4">
          <Activity className="w-8 h-8 text-muted mx-auto" />
          <div>
            <div className="text-sm font-medium text-ink">Проверок пока нет</div>
            <p className="text-xs text-muted mt-1">
              Добавьте сайт, API, порт сервера или домен. Панель будет проверять доступность по расписанию и писать в Telegram при сбоях.
            </p>
          </div>
          {!readOnly && servers.length > 0 && (
            <div className="flex flex-wrap justify-center gap-2 pt-2">
              {servers.slice(0, 4).map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() =>
                    openCreate({
                      name: `${s.name} (SSH)`,
                      type: 'tcp',
                      target: s.host,
                      port: s.ssh_port || 22,
                      server_id: s.id,
                    })
                  }
                  className="inline-flex items-center gap-1.5 bg-soft hover:bg-soft-2 border border-line text-ink text-xs px-3 min-h-10 rounded-lg btn-press"
                >
                  <ServerIcon className="w-3.5 h-3.5 text-muted" />
                  <span>Добавить {s.name}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="bg-card border border-line rounded-xl p-4">
            <div className="text-xs text-muted">Всего проверок</div>
            <div className="text-xl font-semibold text-ink font-mono tabular-nums mt-1">{monitors.length}</div>
          </div>
          <div className="bg-card border border-line rounded-xl p-4">
            <div className="text-xs text-muted">Доступны</div>
            <div className="text-xl font-semibold text-ok font-mono tabular-nums mt-1">{upCount}</div>
          </div>
          <div className="bg-card border border-line rounded-xl p-4">
            <div className="text-xs text-muted">Недоступны</div>
            <div className={`text-xl font-semibold font-mono tabular-nums mt-1 ${downCount > 0 ? 'text-bad' : 'text-ink'}`}>
              {downCount}
            </div>
          </div>
          <div className="bg-card border border-line rounded-xl p-4">
            <div className="text-xs text-muted">Средний аптайм (24ч)</div>
            <div className="text-xl font-semibold text-ink font-mono tabular-nums mt-1">
              {avgUptime24h !== null ? `${avgUptime24h}%` : '—'}
            </div>
          </div>
        </div>
      )}

      {/* Публичная статус-страница */}
      <div className="bg-card border border-line rounded-xl p-4 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <Globe className="w-4 h-4 text-info mt-0.5 shrink-0" />
            <div>
              <div className="text-xs font-medium text-ink">Публичная статус-страница</div>
              <p className="text-xs text-muted mt-0.5">
                Показывает только названия, группы, статусы и проценты аптайма без внутренних URL и ошибок.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {settings.status_page_enabled && (
              <button
                type="button"
                data-guest-ok
                onClick={copyPublicUrl}
                className="inline-flex items-center gap-1.5 bg-soft hover:bg-soft-2 border border-line text-ink text-xs font-medium px-3 py-1.5 rounded-lg btn-press"
              >
                <Copy className="w-3.5 h-3.5" />
                <span>Копировать URL</span>
              </button>
            )}
            {!readOnly && (
              <button
                type="button"
                disabled={savingSettings}
                onClick={handleToggleStatusPage}
                className={`inline-flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-lg border btn-press ${
                  settings.status_page_enabled
                    ? 'bg-ok-soft text-ok border-line'
                    : 'bg-soft text-muted border-line hover:text-ink'
                }`}
              >
                {settings.status_page_enabled ? 'Включена' : 'Включить'}
              </button>
            )}
          </div>
        </div>

        {settings.status_page_enabled && (
          <div className="flex flex-wrap gap-2 border-t border-line pt-3">
            <a
              href="/status"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 bg-soft hover:bg-soft-2 border border-line text-ink text-xs font-medium px-3 py-1.5 rounded-lg btn-press"
            >
              <ExternalLink className="w-3.5 h-3.5 text-info" />
              <span>Открыть страницу</span>
              <span className="font-mono text-muted">/status</span>
            </a>
            <a
              href="/api/uptime/public.rss"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 bg-soft hover:bg-soft-2 border border-line text-ink text-xs font-medium px-3 py-1.5 rounded-lg btn-press"
            >
              <Rss className="w-3.5 h-3.5 text-warn" />
              <span>RSS</span>
              <span className="font-mono text-muted">/api/uptime/public.rss</span>
            </a>
            <a
              href="/api/uptime/public"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 bg-soft hover:bg-soft-2 border border-line text-ink text-xs font-medium px-3 py-1.5 rounded-lg btn-press"
            >
              <FileJson className="w-3.5 h-3.5 text-ok" />
              <span>JSON</span>
              <span className="font-mono text-muted">/api/uptime/public</span>
            </a>
          </div>
        )}
      </div>

      {!readOnly && <StatusAnnouncementsCard />}

      {!loading && monitors.length > 0 && (
        <div className="space-y-3">
          {monitors.map((m) => {
            const badge = STATUS_BADGE[m.status];
            const bars = Array.from({ length: 30 }, (_, idx) => {
              const offset = 30 - m.recent_checks.length;
              return idx < offset ? null : m.recent_checks[idx - offset];
            });
            return (
              <div
                key={m.id}
                className={`bg-card border border-line rounded-xl p-4 space-y-3 ${m.enabled ? '' : 'opacity-60'}`}
              >
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={`text-xs font-medium px-2 py-0.5 rounded-md ${badge.cls}`}>{badge.label}</span>
                      <span className="text-xs font-mono px-1.5 py-0.5 rounded bg-soft text-muted border border-line">
                        {TYPE_LABEL[m.type]}
                      </span>
                      {m.component_group && (
                        <span className="text-xs px-1.5 py-0.5 rounded bg-info-soft text-info">{m.component_group}</span>
                      )}
                      <span className="text-sm font-semibold text-ink truncate">{m.name}</span>
                      {!m.enabled && (
                        <span className="text-xs px-1.5 py-0.5 rounded bg-warn-soft text-warn">Пауза</span>
                      )}
                      {m.ssl_days_remaining !== null && (
                        <span
                          className={`inline-flex items-center gap-1 text-xs font-mono px-1.5 py-0.5 rounded ${
                            m.ssl_days_remaining < 14 ? 'bg-warn-soft text-warn' : 'bg-ok-soft text-ok'
                          }`}
                        >
                          {m.ssl_days_remaining < 14 ? (
                            <ShieldAlert className="w-3 h-3" />
                          ) : (
                            <ShieldCheck className="w-3 h-3" />
                          )}
                          SSL {m.ssl_days_remaining}д
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-muted font-mono truncate">
                      {m.target}
                      {m.type === 'tcp' && m.port ? `:${m.port}` : ''} · каждые {m.interval_sec}с
                    </div>
                    {m.last_error && (
                      <div className="text-xs text-bad break-all">{m.last_error}</div>
                    )}
                    {m.maintenance_start && m.maintenance_end && (
                      <div className="mt-2 flex items-start gap-2 rounded-lg border border-line bg-info-soft/40 px-3 py-2">
                        <CalendarClock className="w-4 h-4 text-info mt-0.5 shrink-0" />
                        <div className="min-w-0 flex-1">
                          <UptimeMaintenanceStatus start={m.maintenance_start} end={m.maintenance_end} />
                        </div>
                        {!readOnly && (
                          <button
                            type="button"
                            title="Отменить обслуживание"
                            disabled={cancelingMaintenanceId === m.id}
                            onClick={() => void handleCancelMaintenance(m)}
                            className="min-h-10 min-w-10 lg:min-h-0 lg:min-w-0 inline-flex items-center justify-center p-2 rounded-lg text-muted hover:text-bad hover:bg-bad-soft transition disabled:opacity-40 btn-press"
                          >
                            <X className={`w-3.5 h-3.5 ${cancelingMaintenanceId === m.id ? 'animate-pulse' : ''}`} />
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-4 shrink-0">
                    <div className="flex items-center gap-4 text-right font-mono tabular-nums">
                      <div>
                        <div className="text-xs text-muted">Пинг</div>
                        <div className="text-xs font-medium text-ink">
                          {m.last_latency_ms !== null ? `${m.last_latency_ms} мс` : '—'}
                        </div>
                      </div>
                      <div>
                        <div className="text-xs text-muted">24ч</div>
                        <div className="text-xs font-medium text-ink">
                          {m.uptime_24h !== null ? `${m.uptime_24h}%` : '—'}
                        </div>
                      </div>
                      <div>
                        <div className="text-xs text-muted">30д</div>
                        <div className="text-xs font-medium text-ink">
                          {m.uptime_30d !== null ? `${m.uptime_30d}%` : '—'}
                        </div>
                      </div>
                    </div>

                    {!readOnly && (
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          title="Проверить сейчас"
                          disabled={checkingId === m.id}
                          onClick={() => handleCheck(m)}
                          className="min-h-10 min-w-10 inline-flex items-center justify-center lg:min-h-0 lg:min-w-0 p-2 rounded-lg bg-soft hover:bg-soft-2 border border-line text-ink btn-press"
                        >
                          <RefreshCw className={`w-3.5 h-3.5 ${checkingId === m.id ? 'animate-spin' : ''}`} />
                        </button>
                        <button
                          type="button"
                          title={m.enabled ? 'Поставить на паузу' : 'Возобновить'}
                          onClick={() => handleToggleEnabled(m)}
                          className="min-h-10 min-w-10 inline-flex items-center justify-center lg:min-h-0 lg:min-w-0 p-2 rounded-lg bg-soft hover:bg-soft-2 border border-line text-ink btn-press"
                        >
                          {m.enabled ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                        </button>
                        <button
                          type="button"
                          title={m.maintenance_start && m.maintenance_end ? 'Изменить обслуживание' : 'Запланировать обслуживание'}
                          onClick={() => setMaintenanceMonitor(m)}
                          className="min-h-10 min-w-10 inline-flex items-center justify-center lg:min-h-0 lg:min-w-0 p-2 rounded-lg bg-soft hover:bg-soft-2 border border-line text-ink btn-press"
                        >
                          <CalendarClock className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          title="Редактировать"
                          onClick={() => openEdit(m)}
                          className="min-h-10 min-w-10 inline-flex items-center justify-center lg:min-h-0 lg:min-w-0 p-2 rounded-lg bg-soft hover:bg-soft-2 border border-line text-ink btn-press"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          title="Удалить"
                          onClick={() => handleDelete(m)}
                          className="min-h-10 min-w-10 inline-flex items-center justify-center lg:min-h-0 lg:min-w-0 p-2 rounded-lg bg-soft hover:bg-bad-soft border border-line text-muted hover:text-bad btn-press"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )}
                  </div>
                </div>

                {/* Полоска последних 30 проверок (как в Uptime Kuma) */}
                <div className="flex items-center gap-1" aria-label="История последних 30 проверок">
                  {bars.map((pt, idx) => (
                    <div
                      key={idx}
                      title={
                        pt
                          ? `${pt.status === 'up' ? 'Доступен' : 'Недоступен'} · ${pt.latency_ms ?? 0} мс · ${new Date(pt.checked_at).toLocaleString('ru-RU')}`
                          : 'Нет данных'
                      }
                      className={`h-5 flex-1 rounded-sm transition ${
                        !pt ? 'bg-soft' : pt.status === 'up' ? 'bg-ok' : 'bg-bad'
                      }`}
                    />
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      )}

      <UptimeIncidents />

      {maintenanceMonitor && (
        <UptimeMaintenanceModal
          monitor={maintenanceMonitor}
          onClose={() => setMaintenanceMonitor(null)}
          onSaved={handleMaintenanceSaved}
        />
      )}

      {modalOpen && (
        <ModalShell
          onClose={() => setModalOpen(false)}
          label={editing ? 'Редактировать проверку' : 'Новая проверка доступности'}
        >
          <div className="bg-card border border-line rounded-2xl shadow-pop w-full max-w-lg p-5 space-y-4">
            <h3 className="text-sm font-semibold text-ink">
              {editing ? 'Редактировать проверку' : 'Новая проверка доступности'}
            </h3>
            <form onSubmit={handleSave} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="uptime-name" className="block text-xs text-muted mb-1">Название</label>
                <input
                  id="uptime-name"
                  type="text"
                  required
                  maxLength={80}
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  placeholder="Мой сайт или сервис"
                  className="w-full bg-paper border border-line rounded-lg px-3 py-2 text-xs text-ink"
                />
              </div>
              <div>
                <label htmlFor="uptime-type" className="block text-xs text-muted mb-1">Тип проверки</label>
                <select
                  id="uptime-type"
                  value={form.type}
                  onChange={(e) => {
                    const nextType = e.target.value as UptimeMonitorType;
                    setForm({
                      ...form,
                      type: nextType,
                      target: nextType === 'http' && !form.target.startsWith('http') ? 'https://' : form.target,
                      port: nextType === 'tcp' ? (form.port ?? 443) : null,
                    });
                  }}
                  className="w-full bg-paper border border-line rounded-lg px-3 py-2 text-xs text-ink"
                >
                  <option value="http">HTTP / HTTPS</option>
                  <option value="tcp">TCP-порт</option>
                  <option value="dns">DNS-запись</option>
                </select>
              </div>
            </div>

            <div>
              <label htmlFor="uptime-component-group" className="block text-xs text-muted mb-1">Группа на статус-странице</label>
              <input
                id="uptime-component-group"
                type="text"
                maxLength={64}
                value={form.component_group ?? ''}
                onChange={(e) => setForm({ ...form, component_group: e.target.value })}
                placeholder="Например: VPN-ноды"
                className="w-full bg-paper border border-line rounded-lg px-3 py-2 text-xs text-ink"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className={form.type === 'tcp' ? 'sm:col-span-2' : 'sm:col-span-3'}>
                <label htmlFor="uptime-target" className="block text-xs text-muted mb-1">
                  {form.type === 'http' ? 'URL' : form.type === 'tcp' ? 'Хост или IP' : 'Домен'}
                </label>
                <input
                  id="uptime-target"
                  type="text"
                  required
                  value={form.target}
                  onChange={(e) => setForm({ ...form, target: e.target.value })}
                  placeholder={form.type === 'http' ? 'https://example.com' : '1.2.3.4'}
                  className="w-full bg-paper border border-line rounded-lg px-3 py-2 text-xs text-ink font-mono"
                />
              </div>
              {form.type === 'tcp' && (
                <div>
                  <label htmlFor="uptime-port" className="block text-xs text-muted mb-1">Порт</label>
                  <input
                    id="uptime-port"
                    type="number"
                    required
                    min={1}
                    max={65535}
                    value={form.port ?? ''}
                    onChange={(e) => setForm({ ...form, port: Number(e.target.value) })}
                    className="w-full bg-paper border border-line rounded-lg px-3 py-2 text-xs text-ink font-mono"
                  />
                </div>
              )}
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              <div>
                <label htmlFor="uptime-interval" className="block text-xs text-muted mb-1">Интервал (сек)</label>
                <input
                  id="uptime-interval"
                  type="number"
                  min={15}
                  max={3600}
                  value={form.interval_sec ?? 60}
                  onChange={(e) => setForm({ ...form, interval_sec: Number(e.target.value) })}
                  className="w-full bg-paper border border-line rounded-lg px-3 py-2 text-xs text-ink font-mono"
                />
              </div>
              <div>
                <label htmlFor="uptime-timeout" className="block text-xs text-muted mb-1">Таймаут (мс)</label>
                <input
                  id="uptime-timeout"
                  type="number"
                  min={1000}
                  max={30000}
                  step={500}
                  value={form.timeout_ms ?? 10000}
                  onChange={(e) => setForm({ ...form, timeout_ms: Number(e.target.value) })}
                  className="w-full bg-paper border border-line rounded-lg px-3 py-2 text-xs text-ink font-mono"
                />
              </div>
              {form.type === 'http' && (
                <div>
                  <label htmlFor="uptime-expected-status" className="block text-xs text-muted mb-1">Ожидаемый код</label>
                  <input
                    id="uptime-expected-status"
                    type="number"
                    min={100}
                    max={599}
                    value={form.expected_status ?? 200}
                    onChange={(e) => setForm({ ...form, expected_status: Number(e.target.value) })}
                    className="w-full bg-paper border border-line rounded-lg px-3 py-2 text-xs text-ink font-mono"
                  />
                </div>
              )}
            </div>

            {form.type === 'http' && (
              <div>
                <label htmlFor="uptime-keyword" className="block text-xs text-muted mb-1">Ключевое слово в ответе (необязательно)</label>
                <input
                  id="uptime-keyword"
                  type="text"
                  maxLength={200}
                  value={form.keyword ?? ''}
                  onChange={(e) => setForm({ ...form, keyword: e.target.value })}
                  placeholder="Например: ok"
                  className="w-full bg-paper border border-line rounded-lg px-3 py-2 text-xs text-ink font-mono"
                />
              </div>
            )}

            <div className="flex flex-wrap gap-4 pt-1">
              {form.type === 'http' && (
                <label className="inline-flex items-center gap-2 text-xs text-ink cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(form.check_ssl)}
                    onChange={(e) => setForm({ ...form, check_ssl: e.target.checked })}
                  />
                  <span>Проверять срок SSL</span>
                </label>
              )}
              <label className="inline-flex items-center gap-2 text-xs text-ink cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(form.notify_telegram)}
                  onChange={(e) => setForm({ ...form, notify_telegram: e.target.checked })}
                />
                <span>Уведомлять в Telegram</span>
              </label>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="px-3.5 py-2 rounded-lg text-xs font-medium bg-soft border border-line text-ink btn-press"
              >
                Отмена
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-4 py-2 rounded-lg text-xs font-semibold bg-brand text-on-accent btn-press"
              >
                {saving ? 'Сохранение…' : editing ? 'Сохранить' : 'Добавить'}
              </button>
            </div>
          </form>
          </div>
        </ModalShell>
      )}
    </div>
  );
};
