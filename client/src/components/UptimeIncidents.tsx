import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, ChevronLeft, ChevronRight, History, RefreshCw } from 'lucide-react';
import { api } from '../api';
import type { UptimeIncident, UptimeIncidentsPage } from '../types';
import { parseServerDate } from '../utils';
import { UptimeIncidentTimelineModal } from './UptimeIncidentTimelineModal';

export const UPTIME_INCIDENTS_PAGE_SIZE = 20;

const REASON_LABELS: Record<string, string> = {
  recovered: 'Восстановлен',
  deleted: 'Монитор удалён',
  changed: 'Проверка изменена',
};

function incidentReasonLabel(reason: string | null): string {
  if (!reason) return '—';
  return REASON_LABELS[reason] ?? reason.replace(/_/g, ' ');
}

const dateLabel = (value: string): string => parseServerDate(value).toLocaleString('ru-RU');

/** Список инцидентов мониторинга для всех читателей раздела; страницы по 20 записей */
export const UptimeIncidents: React.FC = () => {
  const [page, setPage] = useState<UptimeIncidentsPage>({ items: [], total: 0 });
  const [offset, setOffset] = useState(0);
  const [openOnly, setOpenOnly] = useState(true);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<UptimeIncident | null>(null);
  const requestRef = useRef(0);

  const load = useCallback(async (background = false) => {
    const requestId = ++requestRef.current;
    if (!background) setLoading(true);
    try {
      const data = await api.getUptimeIncidents({ offset, openOnly });
      if (requestId !== requestRef.current) return;
      if (offset > 0 && offset >= data.total) {
        setOffset(Math.max(0, Math.ceil(data.total / UPTIME_INCIDENTS_PAGE_SIZE) - 1) * UPTIME_INCIDENTS_PAGE_SIZE);
        return;
      }
      setPage(data);
      setError(null);
    } catch (err) {
      if (requestId === requestRef.current) {
        setError(err instanceof Error ? err.message : 'Не удалось загрузить инциденты');
      }
    } finally {
      if (requestId === requestRef.current) setLoading(false);
    }
  }, [offset, openOnly]);

  useEffect(() => {
    void Promise.resolve().then(() => { void load(); });
    const timer = window.setInterval(() => { void load(true); }, 15000);
    return () => window.clearInterval(timer);
  }, [load]);

  const changeFilter = (nextOpenOnly: boolean) => {
    setOpenOnly(nextOpenOnly);
    setOffset(0);
  };

  const selectedStillVisible = selected && page.items.some((item) => item.id === selected.id)
    ? page.items.find((item) => item.id === selected.id) ?? selected
    : selected;

  return (
    <section data-guest-ok className="bg-card border border-line rounded-xl p-4 space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-ink">Инциденты доступности</h3>
          <p className="text-xs text-muted mt-0.5">
            Открытые и завершённые сбои. Отмечены сбои, которые начались во время обслуживания.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg border border-line bg-paper p-0.5" role="group" aria-label="Фильтр инцидентов">
            <button
              type="button"
              aria-pressed={openOnly}
              onClick={() => changeFilter(true)}
              className={`px-3 py-1.5 rounded-md text-xs font-medium transition ${openOnly ? 'bg-brand text-on-accent' : 'text-muted hover:text-ink'}`}
            >
              Открытые
            </button>
            <button
              type="button"
              aria-pressed={!openOnly}
              onClick={() => changeFilter(false)}
              className={`px-3 py-1.5 rounded-md text-xs font-medium transition ${!openOnly ? 'bg-brand text-on-accent' : 'text-muted hover:text-ink'}`}
            >
              Все
            </button>
          </div>
          <button
            type="button"
            title="Обновить инциденты"
            onClick={() => void load()}
            className="min-h-10 min-w-10 inline-flex items-center justify-center lg:min-h-0 lg:min-w-0 p-2 rounded-lg bg-soft hover:bg-soft-2 border border-line text-ink btn-press"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {error && (
        <div role="alert" className="flex flex-wrap items-center gap-2 p-3 rounded-lg bg-bad-soft border border-line text-xs text-bad">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span className="flex-1 min-w-0 break-words">{error}</span>
          <button type="button" onClick={() => void load()} className="px-3 py-1.5 rounded-lg bg-soft text-ink text-xs font-medium hover:bg-soft-2 transition">
            Повторить
          </button>
        </div>
      )}

      <div className="divide-y divide-line border-y border-line">
        {page.items.map((item) => {
          const open = item.closed_at === null;
          return (
            <div key={item.id} className="py-3 flex flex-col md:flex-row md:items-center gap-3">
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className={`text-xs font-medium px-2 py-0.5 rounded-md ${open ? 'bg-bad-soft text-bad' : 'bg-ok-soft text-ok'}`}>
                    {open ? 'Открыт' : 'Закрыт'}
                  </span>
                  {Boolean(item.maintenance) && (
                    <span className="text-xs font-medium px-2 py-0.5 rounded-md bg-info-soft text-info">Во время обслуживания</span>
                  )}
                  <span className="text-sm font-medium text-ink break-words">{item.name}</span>
                </div>
                <div className="text-xs text-muted font-mono break-words">
                  открыт {dateLabel(item.opened_at)}
                  {item.closed_at ? ` · закрыт ${dateLabel(item.closed_at)}` : ''}
                  {!open ? ` · причина: ${incidentReasonLabel(item.reason)}` : ''}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelected(item)}
                className="inline-flex min-h-10 items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-soft hover:bg-soft-2 border border-line text-xs text-ink transition btn-press md:shrink-0"
              >
                <History className="w-3.5 h-3.5" />
                <span>Хронология</span>
              </button>
            </div>
          );
        })}
        {!loading && page.items.length === 0 && (
          <div className="py-8 text-center text-xs text-muted">
            {error ? 'Инциденты не загрузились' : openOnly ? 'Открытых инцидентов нет' : 'Инцидентов пока нет'}
          </div>
        )}
        {loading && page.items.length === 0 && (
          <div className="py-8 text-center text-xs text-muted">Загрузка инцидентов…</div>
        )}
      </div>

      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-muted">
        <span className="font-mono tabular-nums">
          {page.total ? `${offset + 1}–${Math.min(offset + UPTIME_INCIDENTS_PAGE_SIZE, page.total)} из ${page.total}` : '0 инцидентов'}
        </span>
        <div className="flex gap-2">
          <button
            type="button"
            aria-label="Предыдущая страница инцидентов"
            disabled={offset === 0}
            onClick={() => setOffset(Math.max(0, offset - UPTIME_INCIDENTS_PAGE_SIZE))}
            className="min-h-10 min-w-10 inline-flex items-center justify-center p-2 rounded-lg bg-soft border border-line text-ink disabled:opacity-30 btn-press"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          <button
            type="button"
            aria-label="Следующая страница инцидентов"
            disabled={offset + UPTIME_INCIDENTS_PAGE_SIZE >= page.total}
            onClick={() => setOffset(offset + UPTIME_INCIDENTS_PAGE_SIZE)}
            className="min-h-10 min-w-10 inline-flex items-center justify-center p-2 rounded-lg bg-soft border border-line text-ink disabled:opacity-30 btn-press"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>
      </div>

      {selectedStillVisible && (
        <UptimeIncidentTimelineModal key={selectedStillVisible.id} incident={selectedStillVisible} onClose={() => setSelected(null)} />
      )}
    </section>
  );
};
