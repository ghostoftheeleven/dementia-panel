import React, { useState } from 'react';
import { CalendarClock } from 'lucide-react';
import { api } from '../api';
import type { UptimeMonitor } from '../types';
import { parseServerDate } from '../utils';
import { ModalShell } from './ui/Modal';
import { useFeedback } from './ui/feedback-context';

const inputClass = 'w-full bg-paper border border-line rounded-lg px-3 py-2 text-xs text-ink focus:outline-none focus:border-brand transition';

const pad2 = (value: number): string => String(value).padStart(2, '0');

function toLocalDateTimeInput(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}T${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

const addMinutes = (date: Date, minutes: number): Date => new Date(date.getTime() + minutes * 60_000);

const plusOneYear = (date: Date): Date => {
  return addMinutes(date, 365 * 24 * 60);
};

interface UptimeMaintenanceModalProps {
  monitor: UptimeMonitor;
  onClose: () => void;
  onSaved: (monitor: UptimeMonitor) => void;
}

/** Планирование окна обслуживания монитора: сейчас или в будущем, длительность в целых минутах */
export const UptimeMaintenanceModal: React.FC<UptimeMaintenanceModalProps> = ({ monitor, onClose, onSaved }) => {
  const { toast } = useFeedback();
  const [initial] = useState(() => {
    const openedAt = new Date();
    const existingStart = monitor.maintenance_start ? parseServerDate(monitor.maintenance_start) : null;
    const existingEnd = monitor.maintenance_end ? parseServerDate(monitor.maintenance_end) : null;
    const existingMinutes = existingStart && existingEnd
      ? Math.round((existingEnd.getTime() - existingStart.getTime()) / 60_000)
      : null;
    const futureExisting = existingStart && existingStart.getTime() > openedAt.getTime() ? existingStart : null;
    const defaultStart = futureExisting ?? addMinutes(openedAt, 30);
    defaultStart.setSeconds(0, 0);
    return {
      mode: futureExisting ? 'later' as const : 'now' as const,
      start: toLocalDateTimeInput(defaultStart),
      minutes: String(existingMinutes && existingMinutes >= 1 && existingMinutes <= 10080 ? existingMinutes : 60),
      minStart: toLocalDateTimeInput(addMinutes(openedAt, 1)),
      maxStart: toLocalDateTimeInput(plusOneYear(openedAt)),
    };
  });

  const [mode, setMode] = useState<'now' | 'later'>(initial.mode);
  const [startLocal, setStartLocal] = useState(initial.start);
  const [minutes, setMinutes] = useState(initial.minutes);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);

    if (!/^\d+$/.test(minutes)) {
      setError('Длительность должна быть целым числом минут');
      return;
    }
    const minutesNumber = Number(minutes);
    if (minutesNumber < 1 || minutesNumber > 10080) {
      setError('Длительность — от 1 до 10080 минут (7 суток)');
      return;
    }

    let startIso: string | undefined;
    if (mode === 'later') {
      if (!startLocal) {
        setError('Укажите дату и время начала');
        return;
      }
      const startDate = new Date(startLocal);
      if (Number.isNaN(startDate.getTime())) {
        setError('Некорректные дата и время начала');
        return;
      }
      const now = Date.now();
      if (startDate.getTime() <= now) {
        setError('Начало должно быть в будущем. Для немедленного окна выберите «Сейчас»');
        return;
      }
      if (startDate.getTime() > plusOneYear(new Date(now)).getTime()) {
        setError('Начало должно быть не позже чем через один год');
        return;
      }
      startIso = startDate.toISOString();
    }

    setSaving(true);
    try {
      const updated = await api.scheduleUptimeMaintenance(monitor.id, {
        minutes: minutesNumber,
        ...(startIso ? { start: startIso } : {}),
      });
      toast('Обслуживание запланировано. На время работ уведомления Telegram отключатся', 'success');
      onSaved(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось запланировать обслуживание');
    } finally {
      setSaving(false);
    }
  };

  return (
    <ModalShell onClose={onClose} label={`Обслуживание ${monitor.name}`}>
      <div className="bg-card border border-line rounded-2xl shadow-pop w-full max-w-md p-5 space-y-4">
        <div className="flex items-start gap-3">
          <span className="p-2 rounded-lg bg-info-soft text-info shrink-0">
            <CalendarClock className="w-4 h-4" />
          </span>
          <div>
            <h3 className="text-sm font-semibold text-ink">Обслуживание «{monitor.name}»</h3>
            <p className="text-xs text-muted mt-1">
              Проверки продолжат выполняться и попадут в историю, но уведомления Telegram будут отключены до конца окна.
            </p>
          </div>
        </div>

        <form noValidate onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Когда начать обслуживание">
            <label className={`flex items-center justify-center gap-2 rounded-lg border px-3 py-2 text-xs cursor-pointer focus-within:ring-1 focus-within:ring-brand ${mode === 'now' ? 'border-brand text-ink bg-soft' : 'border-line text-muted bg-paper'}`}>
              <input type="radio" name="maintenance-mode" className="sr-only" checked={mode === 'now'} onChange={() => setMode('now')} />
              Сейчас
            </label>
            <label className={`flex items-center justify-center gap-2 rounded-lg border px-3 py-2 text-xs cursor-pointer focus-within:ring-1 focus-within:ring-brand ${mode === 'later' ? 'border-brand text-ink bg-soft' : 'border-line text-muted bg-paper'}`}>
              <input type="radio" name="maintenance-mode" className="sr-only" checked={mode === 'later'} onChange={() => setMode('later')} />
              По расписанию
            </label>
          </div>

          {mode === 'later' && (
            <div>
              <label htmlFor="maintenance-start" className="block text-xs text-muted mb-1">Начало (локальное время)</label>
              <input
                id="maintenance-start"
                type="datetime-local"
                step={60}
                min={initial.minStart}
                max={initial.maxStart}
                value={startLocal}
                onChange={(e) => setStartLocal(e.target.value)}
                className={`${inputClass} font-mono`}
                required
              />
            </div>
          )}

          <div>
            <label htmlFor="maintenance-minutes" className="block text-xs text-muted mb-1">Длительность, минут</label>
            <input
              id="maintenance-minutes"
              type="number"
              inputMode="numeric"
              min={1}
              max={10080}
              step={1}
              value={minutes}
              onChange={(e) => setMinutes(e.target.value)}
              className={`${inputClass} font-mono`}
              required
            />
            <p className="text-xs text-faint mt-1">От 1 минуты до 10080 минут (7 суток). Начало — не позже одного года.</p>
          </div>

          {error && <div role="alert" className="text-xs text-bad bg-bad-soft border border-line rounded-lg px-3 py-2">{error}</div>}

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 rounded-lg text-xs font-medium bg-soft border border-line text-ink btn-press"
            >
              Отмена
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 rounded-lg text-xs font-semibold bg-brand text-on-accent btn-press disabled:opacity-50"
            >
              {saving ? 'Сохранение…' : 'Запланировать'}
            </button>
          </div>
        </form>
      </div>
    </ModalShell>
  );
};
