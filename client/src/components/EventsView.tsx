import { IconButton } from './ui/Controls';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, ChevronLeft, ChevronRight, Info, RefreshCw, XCircle } from 'lucide-react';
import { api } from '../api';
import type { EventLevel, EventsPage } from '../types';
import { parseServerDate } from '../utils';
import { EventsTimelineFilters } from './EventsTimelineFilters';

const labels: Record<EventLevel, string> = { info: 'Информация', warning: 'Предупреждение', error: 'Ошибка' };
const icons = { info: Info, warning: AlertTriangle, error: XCircle };
const colors = { info: 'text-info bg-info-soft', warning: 'text-warn bg-warn-soft', error: 'text-bad bg-bad-soft' };
function displayLevel(value: string): EventLevel {
  if (value === 'warn') return 'warning';
  return value === 'warning' || value === 'error' ? value : 'info';
}

const localDateTimeMs = (value: string, endOfMinute = false): number | null => {
  if (!value) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.getTime() + (endOfMinute && value.length === 16 ? 59999 : 0);
};

export const EventsView: React.FC = () => {
  const [level, setLevel] = useState<EventLevel | ''>('');
  const [query, setQuery] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState<EventsPage>({ items: [], total: 0 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const limit = 50;
  // Номер последнего запроса: ответ на быстро сменённый фильтр/страницу не должен перезаписать актуальный
  const requestRef = useRef(0);

  const load = useCallback(async () => {
    const requestId = ++requestRef.current;
    setLoading(true);
    try {
      const data = await api.getEvents({ level: level || undefined, limit, offset });
      if (requestId === requestRef.current) {
        setPage(data);
        setError(null);
      }
    } catch (err: any) {
      if (requestId === requestRef.current) setError(err.message || 'Не удалось загрузить события');
    } finally {
      if (requestId === requestRef.current) setLoading(false);
    }
  }, [level, offset]);

  useEffect(() => { void Promise.resolve().then(load); }, [load]);

  const normalizedQuery = query.trim().toLowerCase();
  const fromMs = localDateTimeMs(from);
  const toMs = localDateTimeMs(to, true);
  const filtersActive = Boolean(normalizedQuery || from || to);
  const filteredEvents = page.items.filter((event) => {
    const eventMs = parseServerDate(event.created_at).getTime();
    if (fromMs !== null && eventMs < fromMs) return false;
    if (toMs !== null && eventMs > toMs) return false;
    if (!normalizedQuery) return true;
    return [event.message, event.type, event.entity_kind ?? '', event.level, labels[displayLevel(event.level)]]
      .join(' ')
      .toLowerCase()
      .includes(normalizedQuery);
  });

  const exportJson = () => {
    const safeEvents = filteredEvents.map((event) => ({
      type: event.type,
      created_at: event.created_at,
      level: event.level,
    }));
    const blob = new Blob([JSON.stringify(safeEvents, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `dementia-events-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  return (
    <section data-guest-ok className="bg-card border border-line rounded-2xl p-3 sm:p-5 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-xl font-bold text-ink">Журнал событий</h2>
          <p className="text-sm text-muted mt-1">Последние 5000 событий панели</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <IconButton aria-label="Обновить журнал" onClick={() => void load()} title="Обновить"><RefreshCw className={`size-4 ${loading ? 'animate-spin' : ''}`} /></IconButton>
        </div>
      </div>

      <EventsTimelineFilters
        levelControl={<select aria-label="Уровень событий" value={level} onChange={(e) => { setLevel(e.target.value as EventLevel | ''); setOffset(0); }} className="bg-paper border border-line rounded-xl px-3 py-2 text-sm text-ink">
            <option value="">Все уровни</option>
            <option value="info">Информация</option>
            <option value="warning">Предупреждения</option>
            <option value="error">Ошибки</option>
          </select>}
        query={query}
        from={from}
        to={to}
        filteredCount={filteredEvents.length}
        loadedCount={page.items.length}
        onQueryChange={setQuery}
        onFromChange={setFrom}
        onToChange={setTo}
        onResetTime={() => { setFrom(''); setTo(''); }}
        onExport={exportJson}
      />

      {error && (
        <div role="alert" className="flex flex-wrap items-center gap-2 p-3 rounded-xl bg-bad-soft border border-line text-xs text-bad">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span className="flex-1 min-w-0 break-words">{error}</span>
          <button onClick={() => void load()} className="px-3 py-1.5 rounded-lg bg-soft text-ink text-xs font-medium hover:bg-soft-2 transition">
            Повторить
          </button>
        </div>
      )}

      <div className="divide-y divide-line border-y border-line">
        {filteredEvents.map((event) => {
          const severity = displayLevel(event.level);
          const Icon = icons[severity];
          return (
            <div key={event.id} className="py-3 flex items-start gap-3">
              <span className={`p-1.5 rounded-lg shrink-0 ${colors[severity]}`}><Icon className="w-4 h-4" /></span>
              {/* На телефоне время — под сообщением: колонка справа отнимала треть ширины */}
              <div className="min-w-0 flex-1 sm:flex sm:items-start sm:gap-3">
                <div className="min-w-0 flex-1">
                  <div className="text-sm text-ink break-words">{event.message}</div>
                  <div className="text-xs text-faint mt-1 font-mono break-words">{event.type}{event.entity_kind ? ` · ${event.entity_kind} #${event.entity_id}` : ''}</div>
                </div>
                <time className="block mt-1 sm:mt-0 text-xs text-muted whitespace-nowrap">{parseServerDate(event.created_at).toLocaleString('ru-RU')}</time>
              </div>
              <span className="sr-only">{labels[severity]}</span>
            </div>
          );
        })}
        {!loading && filteredEvents.length === 0 && <div className="py-12 text-center text-sm text-muted">{error ? 'События не загрузились' : filtersActive ? 'По фильтрам ничего не найдено' : 'Событий пока нет'}</div>}
      </div>

      <div className="flex items-center justify-between text-sm text-muted">
        <span>{page.total ? `${offset + 1}–${Math.min(offset + limit, page.total)} из ${page.total}` : '0 событий'}</span>
        <div className="flex gap-2">
          <button aria-label="Предыдущая страница" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - limit))} className="p-2 rounded-full bg-paper disabled:opacity-30"><ChevronLeft className="w-4 h-4" /></button>
          <button aria-label="Следующая страница" disabled={offset + limit >= page.total} onClick={() => setOffset(offset + limit)} className="p-2 rounded-full bg-paper disabled:opacity-30"><ChevronRight className="w-4 h-4" /></button>
        </div>
      </div>
    </section>
  );
};
