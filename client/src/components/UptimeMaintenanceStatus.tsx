import React, { useEffect, useState } from 'react';
import { parseServerDate } from '../utils';

type PluralForms = [one: string, few: string, many: string];

const plural = (value: number, forms: PluralForms): string => {
  const mod10 = value % 10;
  const mod100 = value % 100;
  if (mod10 === 1 && mod100 !== 11) return forms[0];
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return forms[1];
  return forms[2];
};

const unit = (value: number, forms: PluralForms): string => `${value} ${plural(value, forms)}`;

/** Короткий русский обратный отсчёт: максимум два значимых разряда, чтобы строка помещалась в карточку */
function formatMaintenanceCountdown(ms: number): string {
  let rest = Math.max(0, Math.ceil(ms / 1000));
  const days = Math.floor(rest / 86400);
  rest %= 86400;
  const hours = Math.floor(rest / 3600);
  rest %= 3600;
  const minutes = Math.floor(rest / 60);
  const seconds = rest % 60;

  const parts: string[] = [];
  if (days > 0) parts.push(unit(days, ['день', 'дня', 'дней']));
  if (hours > 0) parts.push(unit(hours, ['час', 'часа', 'часов']));
  if (minutes > 0 && parts.length < 2) parts.push(unit(minutes, ['минута', 'минуты', 'минут']));
  if (seconds > 0 && parts.length < 2) parts.push(unit(seconds, ['секунда', 'секунды', 'секунд']));
  return parts.slice(0, 2).join(' ') || '0 секунд';
}

function maintenancePhase(start: string, end: string, nowMs: number): 'scheduled' | 'active' | 'finished' | null {
  const startMs = parseServerDate(start).getTime();
  const endMs = parseServerDate(end).getTime();
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return null;
  if (nowMs < startMs) return 'scheduled';
  if (nowMs < endMs) return 'active';
  return 'finished';
}

interface UptimeMaintenanceStatusProps {
  start: string;
  end: string;
}

/** Живое состояние окна обслуживания: фаза, обратный отсчёт и напоминание о режиме проверок */
export const UptimeMaintenanceStatus: React.FC<UptimeMaintenanceStatusProps> = ({ start, end }) => {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    // После конца окна обратный отсчёт не нужен: интервал на секунду не должен жить вечно
    const tick = () => {
      const current = Date.now();
      setNow(current);
      const phase = maintenancePhase(start, end, current);
      return phase === 'scheduled' || phase === 'active';
    };
    if (!tick()) return;
    const timer = window.setInterval(() => {
      if (!tick()) window.clearInterval(timer);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [start, end]);

  const startDate = parseServerDate(start);
  const endDate = parseServerDate(end);
  const phase = maintenancePhase(start, end, now);
  if (!phase) return null;

  const title = phase === 'active' ? 'Идёт обслуживание' : phase === 'scheduled' ? 'Обслуживание запланировано' : 'Обслуживание завершено';
  const countdown = phase === 'scheduled'
    ? `Начнётся через ${formatMaintenanceCountdown(startDate.getTime() - now)}`
    : phase === 'active'
      ? `До конца ${formatMaintenanceCountdown(endDate.getTime() - now)}`
      : 'Окно обслуживания истекло';

  return (
    <div className="min-w-0">
      <div className="text-xs font-medium text-info">{title}</div>
      <div className="text-xs text-ink font-mono tabular-nums mt-0.5" aria-label="Обратный отсчёт обслуживания">
        {countdown}
      </div>
      <div className="text-xs text-muted mt-0.5">
        {startDate.toLocaleString('ru-RU')} — {endDate.toLocaleString('ru-RU')} · {phase === 'active' ? 'проверки продолжаются, уведомления Telegram отключены' : phase === 'scheduled' ? 'на время работ уведомления Telegram будут отключены' : 'ожидается контрольная проверка'}
      </div>
    </div>
  );
};
