import React from 'react';
import { Download, Search, X } from 'lucide-react';

interface EventsTimelineFiltersProps {
  levelControl: React.ReactNode;
  query: string;
  from: string;
  to: string;
  filteredCount: number;
  loadedCount: number;
  onQueryChange: (value: string) => void;
  onFromChange: (value: string) => void;
  onToChange: (value: string) => void;
  onResetTime: () => void;
  onExport: () => void;
}

const inputClass = 'w-full bg-paper border border-line rounded-xl px-3 py-2 text-xs text-ink placeholder-faint focus:outline-none focus:border-brand transition';
const buttonClass = 'inline-flex min-h-10 items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-soft hover:bg-soft-2 border border-line text-xs text-muted hover:text-ink transition disabled:opacity-40 btn-press';

export const EventsTimelineFilters: React.FC<EventsTimelineFiltersProps> = ({
  levelControl,
  query,
  from,
  to,
  filteredCount,
  loadedCount,
  onQueryChange,
  onFromChange,
  onToChange,
  onResetTime,
  onExport,
}) => {
  const timeFilterActive = Boolean(from || to);

  return (
    <div className="border-y border-line py-4 space-y-3">
      <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-[minmax(155px,1fr)_auto_auto_auto_auto_auto] xl:items-end">
        <label className="flex flex-col gap-1"><span className="text-xs text-muted">Уровень</span>{levelControl}</label>
        <label className="space-y-1 md:col-span-2 xl:col-span-1">
          <span className="block text-xs text-muted">Поиск</span>
          <span className="relative block">
            <Search className="w-4 h-4 text-faint absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              aria-label="Поиск событий"
              value={query}
              onChange={(e) => onQueryChange(e.target.value)}
              placeholder="Текст или категория"
              className={`${inputClass} pl-9`}
            />
          </span>
        </label>

        <label className="space-y-1">
          <span className="block text-xs text-muted">События с</span>
          <input
            type="datetime-local"
            aria-label="События с"
            step={60}
            value={from}
            onChange={(e) => onFromChange(e.target.value)}
            className={inputClass}
          />
        </label>

        <label className="space-y-1">
          <span className="block text-xs text-muted">События по</span>
          <input
            type="datetime-local"
            aria-label="События по"
            step={60}
            value={to}
            onChange={(e) => onToChange(e.target.value)}
            className={inputClass}
          />
        </label>

        <button
          type="button"
          onClick={onResetTime}
          disabled={!timeFilterActive}
          className={`${buttonClass} md:col-span-1`}
        >
          <X className="w-3.5 h-3.5" />
          <span>Сбросить время</span>
        </button>

        <button
          type="button"
          onClick={onExport}
          disabled={filteredCount === 0}
          className={`${buttonClass} md:col-span-2 xl:col-span-1`}
        >
          <Download className="w-3.5 h-3.5" />
          <span>Экспорт JSON</span>
        </button>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs text-faint">
        <span>Время локальное. Фильтры действуют на загруженную страницу. В экспорт попадают только тип, время и уровень события.</span>
        <span aria-live="polite" className="font-mono">Показано {filteredCount} из {loadedCount}</span>
      </div>
    </div>
  );
};
