import React, { useEffect, useState } from 'react';
import { Download, History } from 'lucide-react';
import { api } from '../api';
import type { UptimeIncident, UptimeIncidentTimelineEntry } from '../types';
import { parseServerDate } from '../utils';
import { ModalShell } from './ui/Modal';

const KIND_LABELS: Record<string, string> = {
  check: 'Проверка',
  event: 'Событие',
  sync: 'Синхронизация',
  incident: 'Инцидент',
};

const STATE_LABELS: Record<string, string> = {
  up: 'доступен',
  down: 'недоступен',
  pending: 'ожидает проверки',
  opened: 'инцидент открыт',
  closed: 'инцидент закрыт',
  recovered: 'восстановлен',
  deleted: 'монитор удалён',
  changed: 'параметры проверки изменены',
  queued: 'в очереди',
  running: 'выполняется',
  failed: 'ошибка',
  done: 'выполнена',
  'server.updated': 'изменены настройки ноды',
  'server.created': 'нода добавлена',
  'server.deleted': 'нода удалена',
  'uptime.up': 'доступность восстановлена',
  'uptime.down': 'проверка не пройдена',
  'uptime.changed': 'изменены настройки проверки',
  'uptime.scheduled': 'обслуживание назначено',
  'uptime.cancelled': 'обслуживание отменено',
  maintenance_started: 'обслуживание началось',
  maintenance_finished: 'обслуживание завершилось',
  maintenance_cancelled: 'обслуживание отменено',
};

function incidentKindLabel(kind: string): string {
  return KIND_LABELS[kind] ?? kind;
}

function incidentStateLabel(state: string): string {
  return STATE_LABELS[state] ?? state.replace(/_/g, ' ');
}

const timeLabel = (value: string): string => parseServerDate(value).toLocaleString('ru-RU');

interface UptimeIncidentTimelineModalProps {
  incident: UptimeIncident;
  onClose: () => void;
}

/** Хронология инцидента. Экспорт сознательно ограничен безопасными полями at/kind/state из контракта API */
export const UptimeIncidentTimelineModal: React.FC<UptimeIncidentTimelineModalProps> = ({ incident, onClose }) => {
  const [entries, setEntries] = useState<UptimeIncidentTimelineEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api.getUptimeIncidentTimeline(incident.id)
      .then((items) => {
        if (!cancelled) setEntries(items);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Не удалось загрузить хронологию');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => { cancelled = true; };
  }, [incident.id]);

  const exportJson = () => {
    const safeEntries = entries.map(({ at, kind, state }) => ({ at, kind, state }));
    const blob = new Blob([JSON.stringify(safeEntries, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `dementia-uptime-incident-${incident.id}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  return (
    <ModalShell onClose={onClose} label={`Хронология инцидента ${incident.name}`}>
      <div className="bg-card border border-line rounded-2xl shadow-pop w-full max-w-2xl p-5 space-y-4 max-h-[85vh] overflow-y-auto">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            <span className="p-2 rounded-lg bg-bad-soft text-bad shrink-0">
              <History className="w-4 h-4" />
            </span>
            <div className="min-w-0">
              <h3 className="text-sm font-semibold text-ink break-words">Инцидент «{incident.name}»</h3>
              <p className="text-xs text-muted mt-1 font-mono">
                открыт {timeLabel(incident.opened_at)}
                {incident.closed_at ? ` · закрыт ${timeLabel(incident.closed_at)}` : ' · ещё открыт'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={exportJson}
            disabled={entries.length === 0}
            className="inline-flex min-h-10 items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-soft hover:bg-soft-2 border border-line text-xs text-ink transition disabled:opacity-40 btn-press shrink-0"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Экспорт JSON</span>
          </button>
        </div>

        {loading ? (
          <div className="py-8 text-center text-xs text-muted">Загрузка хронологии…</div>
        ) : error ? (
          <div role="alert" className="text-xs text-bad bg-bad-soft border border-line rounded-lg px-3 py-2">{error}</div>
        ) : entries.length === 0 ? (
          <div className="py-8 text-center text-xs text-muted">Записей хронологии пока нет</div>
        ) : (
          <ol className="relative border-l border-line ml-2 space-y-4 py-1">
            {entries.map((entry, index) => (
              <li key={`${entry.at}-${entry.kind}-${entry.state}-${index}`} className="relative pl-5">
                <span className="absolute -left-[5px] top-1.5 w-2.5 h-2.5 rounded-full bg-brand border border-card" aria-hidden="true" />
                <div className="flex flex-col sm:flex-row sm:items-baseline justify-between gap-1">
                  <div className="text-xs text-ink">
                    <span className="font-medium">{incidentKindLabel(entry.kind)}</span>
                    <span className="text-muted"> — </span>
                    <span>{incidentStateLabel(entry.state)}</span>
                  </div>
                  <time className="text-xs text-muted font-mono whitespace-nowrap">{timeLabel(entry.at)}</time>
                </div>
              </li>
            ))}
          </ol>
        )}

        <div className="flex items-center justify-between gap-3 pt-1">
          <p className="text-xs text-faint">В экспорт попадают только время, тип и состояние записи.</p>
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-2 rounded-lg text-xs font-medium bg-soft border border-line text-ink btn-press"
          >
            Закрыть
          </button>
        </div>
      </div>
    </ModalShell>
  );
};
