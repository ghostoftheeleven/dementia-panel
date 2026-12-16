import React, { useEffect, useMemo, useState } from 'react';
import { Archive, ArchiveRestore, CalendarPlus, Server as ServerIcon, X } from 'lucide-react';
import type { Subscriber, SubscriberLimitHistoryEntry } from '../types';
import { api } from '../api';
import { countryFlag, countryName, formatBytes, parseServerDate } from '../utils';
import { ModalShell } from './ui/Modal';
import { useFeedback } from './ui/feedback-context';

interface SubscriberDetailsModalProps {
  subscriber: Subscriber;
  onClose: () => void;
  onUpdated: (subscriber: Subscriber) => void;
}

function formatDate(value: string | null): string {
  if (!value) return 'не задан';
  const date = parseServerDate(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('ru-RU');
}

function limitText(value: number | null): string {
  if (value === null) return 'не задан';
  return value > 0 ? formatBytes(value) : 'безлимит';
}

function actionText(action: string): string {
  const names: Record<string, string> = {
    extend: 'Продление',
    tariff: 'Применён тариф',
    reset_traffic: 'Сброс трафика',
    create: 'Создание пользователя',
    update: 'Изменение лимитов',
    archive: 'Архивирование',
    unarchive: 'Восстановление из архива',
  };
  return names[action] ?? action;
}

function historyChange(entry: SubscriberLimitHistoryEntry): string {
  const parts: string[] = [];
  if (entry.old_traffic_limit !== entry.new_traffic_limit) {
    parts.push(`трафик: ${limitText(entry.old_traffic_limit)} → ${limitText(entry.new_traffic_limit)}`);
  }
  if (entry.old_expire_at !== entry.new_expire_at) {
    parts.push(`срок: ${formatDate(entry.old_expire_at)} → ${formatDate(entry.new_expire_at)}`);
  }
  return parts.join('; ');
}

export const SubscriberDetailsModal: React.FC<SubscriberDetailsModalProps> = ({ subscriber: initialSubscriber, onClose, onUpdated }) => {
  const { toast } = useFeedback();
  const [subscriber, setSubscriber] = useState(initialSubscriber);
  const [history, setHistory] = useState<SubscriberLimitHistoryEntry[]>([]);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'extend' | 'archive' | null>(null);

  useEffect(() => {
    let cancelled = false;
    void Promise.resolve().then(() => api.getSubscriberHistory(initialSubscriber.id))
      .then((entries) => { if (!cancelled) setHistory(Array.isArray(entries) ? entries : []); })
      .catch((err: unknown) => { if (!cancelled) setHistoryError(err instanceof Error ? err.message : 'Ошибка загрузки истории'); })
      .finally(() => { if (!cancelled) setHistoryLoading(false); });
    return () => { cancelled = true; };
  }, [initialSubscriber.id]);

  const status = useMemo(() => {
    if (subscriber.archived) return { text: 'В архиве', className: 'bg-soft text-muted' };
    if (!subscriber.enabled) return { text: 'Отключен', className: 'bg-soft text-muted' };
    if (subscriber.suspended) return { text: subscriber.expired ? 'Срок истёк' : 'Лимит исчерпан', className: 'bg-warn-soft text-warn' };
    return { text: 'Активен', className: 'bg-ok-soft text-ok' };
  }, [subscriber]);

  const acceptUpdate = (updated: Subscriber) => {
    setSubscriber(updated);
    onUpdated(updated);
  };

  const extend30 = async () => {
    setBusy('extend');
    try {
      const base = subscriber.expire_at && parseServerDate(subscriber.expire_at).getTime() > Date.now()
        ? parseServerDate(subscriber.expire_at)
        : new Date();
      const until = new Date(base.getTime());
      until.setDate(until.getDate() + 30);
      acceptUpdate(await api.updateSubscriber(subscriber.id, { expire_at: until.toISOString() }));
      toast('Пользователь продлён на 30 дней', 'success');
      try {
        setHistory(await api.getSubscriberHistory(subscriber.id));
      } catch {
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Ошибка продления пользователя', 'error');
    } finally {
      setBusy(null);
    }
  };

  const toggleArchive = async () => {
    setBusy('archive');
    try {
      const updated = subscriber.archived
        ? await api.unarchiveSubscriber(subscriber.id)
        : await api.archiveSubscriber(subscriber.id);
      acceptUpdate(updated);
      toast(updated.archived ? 'Пользователь архивирован' : 'Пользователь восстановлен из архива', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Ошибка изменения архива', 'error');
    } finally {
      setBusy(null);
    }
  };

  const trafficPercent = subscriber.traffic_limit > 0
    ? Math.min(100, Math.round((subscriber.traffic_used / subscriber.traffic_limit) * 100))
    : 0;

  return (
    <ModalShell label={`Карточка пользователя ${subscriber.name}`} onClose={onClose}>
      <div className="bg-card border border-line rounded-2xl w-full max-w-2xl shadow-pop overflow-hidden flex flex-col max-h-[90vh]">
        <div className="flex items-start justify-between gap-4 px-6 py-4 border-b border-line">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-semibold text-ink truncate">{subscriber.name}</h2>
              {subscriber.country && <span title={countryName(subscriber.country)} className="text-sm leading-none">{countryFlag(subscriber.country)}</span>}
              <span className={`inline-flex px-2 py-0.5 rounded-full text-xs font-semibold border border-line ${status.className}`}>{status.text}</span>
              {subscriber.archived && <span className="inline-flex px-2 py-0.5 rounded-full text-xs font-semibold bg-soft text-muted border border-line">Архив</span>}
            </div>
            <p className="text-xs text-muted mt-1">Создан {formatDate(subscriber.created_at)}</p>
          </div>
          <button onClick={onClose} aria-label="Закрыть" className="text-muted hover:text-ink transition p-1 rounded-lg hover:bg-soft border border-line shrink-0">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 space-y-6 overflow-y-auto">
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy !== null} onClick={() => void extend30()} className="inline-flex items-center gap-1.5 bg-brand text-on-accent font-bold text-xs px-3.5 py-2 rounded-lg transition btn-press disabled:opacity-50">
              <CalendarPlus className="w-4 h-4" />
              {busy === 'extend' ? 'Продление…' : 'Продлить +30д'}
            </button>
            <button type="button" disabled={busy !== null} onClick={() => void toggleArchive()} className="inline-flex items-center gap-1.5 bg-soft border border-line text-ink text-xs font-medium px-3.5 py-2 rounded-lg transition btn-press disabled:opacity-50">
              {subscriber.archived ? <ArchiveRestore className="w-4 h-4 text-ok" /> : <Archive className="w-4 h-4 text-warn" />}
              {busy === 'archive' ? 'Применение…' : subscriber.archived ? 'Разархивировать' : 'Архивировать'}
            </button>
          </div>

          <div className="grid sm:grid-cols-2 gap-3">
            <div className="bg-paper border border-line rounded-xl p-3.5">
              <p className="text-xs font-medium text-muted">Группа</p>
              <p className="text-sm text-ink mt-1">{subscriber.group_name || <span className="text-faint">Не задана</span>}</p>
            </div>
            <div className="bg-paper border border-line rounded-xl p-3.5">
              <p className="text-xs font-medium text-muted">Метки</p>
              <div className="flex flex-wrap gap-1.5 mt-1.5">
                {subscriber.tags?.length ? subscriber.tags.map((tag) => (
                  <span key={tag} className="px-2 py-0.5 rounded-md text-xs bg-info-soft text-info border border-line">{tag}</span>
                )) : <span className="text-sm text-faint">Нет меток</span>}
              </div>
            </div>
          </div>

          <div className="bg-paper border border-line rounded-xl p-3.5">
            <p className="text-xs font-medium text-muted">Заметки</p>
            <p className="text-sm text-ink mt-1 whitespace-pre-line break-words">{subscriber.notes || <span className="text-faint">Нет заметок</span>}</p>
          </div>

          <div className="bg-paper border border-line rounded-xl p-3.5 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <p className="text-xs font-medium text-muted">Трафик и срок</p>
              <p className="text-xs font-mono text-muted">до {formatDate(subscriber.expire_at)}</p>
            </div>
            <div>
              <div className="flex items-center justify-between text-xs text-muted mb-1.5">
                <span>Использовано {formatBytes(subscriber.traffic_used)}</span>
                <span>{subscriber.traffic_limit > 0 ? `из ${formatBytes(subscriber.traffic_limit)}` : 'безлимит'}</span>
              </div>
              {subscriber.traffic_limit > 0 && (
                <div className="h-2 rounded-full bg-soft overflow-hidden">
                  <div className={`h-full rounded-full ${trafficPercent >= 90 ? 'bg-bad' : trafficPercent >= 70 ? 'bg-warn' : 'bg-ok'}`} style={{ width: `${trafficPercent}%` }} />
                </div>
              )}
            </div>
            <div className="grid grid-cols-2 gap-3 text-xs font-mono">
              <div className="bg-card border border-line rounded-lg p-2.5">
                <p className="text-faint font-sans">Получено</p>
                <p className="text-ok mt-1">{formatBytes(subscriber.total_tx)}</p>
              </div>
              <div className="bg-card border border-line rounded-lg p-2.5">
                <p className="text-faint font-sans">Отправлено</p>
                <p className="text-info mt-1">{formatBytes(subscriber.total_rx)}</p>
              </div>
            </div>
          </div>

          <div>
            <p className="text-xs font-medium text-muted mb-2">Серверы доступа</p>
            {subscriber.servers?.length ? (
              <div className="flex flex-wrap gap-1.5">
                {subscriber.servers.map((server) => (
                  <span key={server.id} className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs bg-paper border border-line text-ink">
                    <ServerIcon className="w-3 h-3 text-ok" />
                    {server.name}
                  </span>
                ))}
              </div>
            ) : <p className="text-xs text-faint italic">Нет доступа к нодам</p>}
          </div>

          <div>
            <p className="text-xs font-medium text-muted mb-2">История лимитов и продлений</p>
            {historyLoading ? (
              <p className="text-xs text-muted py-4 text-center bg-paper border border-line rounded-xl">Загрузка истории…</p>
            ) : historyError ? (
              <p role="alert" className="text-xs text-bad py-4 px-3 bg-bad-soft border border-line rounded-xl">{historyError}</p>
            ) : history.length === 0 ? (
              <p className="text-xs text-faint py-4 text-center bg-paper border border-dashed border-line rounded-xl">История пока пуста</p>
            ) : (
              <ul className="space-y-2" aria-label="История лимитов">
                {history.map((entry) => {
                  const change = historyChange(entry);
                  return (
                    <li key={entry.id} className="bg-paper border border-line rounded-xl p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-xs font-semibold text-ink">{actionText(entry.action)}</p>
                        <p className="text-xs font-mono text-faint">{formatDate(entry.created_at)}</p>
                      </div>
                      {change && <p className="text-xs text-muted mt-1.5">{change}</p>}
                      {entry.note && <p className="text-xs text-muted mt-1.5 whitespace-pre-line">{entry.note}</p>}
                      <p className="text-xs text-faint mt-1.5">Инициатор: {entry.actor}</p>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      </div>
    </ModalShell>
  );
};
