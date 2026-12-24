import { MetricCurve } from './ui/MetricCurve';
import React, { useEffect, useState } from 'react';
import { Activity } from 'lucide-react';
import type { MetricsRange, ResourceForecastItem, Server, ServerMetricsPoint, ServerResourceForecast } from '../types';
import { api } from '../api';
import { formatBytes } from '../utils';

interface NodeResourcesProps {
  server: Server;
}

const RANGES: { id: MetricsRange; label: string }[] = [
  { id: '1h', label: '1ч' },
  { id: '6h', label: '6ч' },
  { id: '24h', label: '24ч' },
  { id: '7d', label: '7д' },
  { id: '30d', label: '30д' },
  { id: '1y', label: '1г' },
];

const CHART_W = 340;
const CHART_H = 104;
const PAD_X = 6;
const PAD_Y = 8;

function barTone(percent: number | null): string {
  if (percent === null) return 'bg-faint/40';
  if (percent >= 90) return 'bg-bad';
  if (percent >= 80) return 'bg-warn';
  return 'bg-brand';
}

function textTone(percent: number | null): string {
  if (percent === null) return 'text-faint';
  if (percent >= 90) return 'text-bad';
  if (percent >= 80) return 'text-warn';
  return 'text-ink';
}

function formatPct(value: number | null): string {
  return value === null ? '—' : `${value.toFixed(1)}%`;
}

function formatTime(isoUtc: string, range: MetricsRange): string {
  const normalized = isoUtc.includes('T') ? isoUtc : `${isoUtc.replace(' ', 'T')}Z`;
  const d = new Date(normalized);
  if (Number.isNaN(d.getTime())) return isoUtc;
  if (range === '1y') {
    return d.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: '2-digit' });
  }
  if (range === '7d' || range === '30d') {
    return d.toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  }
  return d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
}

function formatUptime(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  if (minutes < 1) return 'менее минуты';
  if (minutes < 60) return `${minutes} мин`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} ч`;
  const days = Math.floor(hours / 24);
  const restHours = hours % 24;
  return restHours > 0 ? `${days} д ${restHours} ч` : `${days} д`;
}

function forecastText(label: string, item: ResourceForecastItem): string {
  const slope = item.slope_per_day !== null ? ` (+${item.slope_per_day.toFixed(1)}%/сут)` : '';
  return `Прогноз ${label}: 90% через ~${Math.max(0, Math.round(item.days_to_90 ?? 0))} д${slope}`;
}

function coordinates(points: ServerMetricsPoint[], getter: (p: ServerMetricsPoint) => number | null) {
  return points.map((point, index) => {
    const value = getter(point);
    if (value == null) return null;
    return {
      x: PAD_X + index / Math.max(1, points.length - 1) * (CHART_W - PAD_X * 2),
      y: PAD_Y + (1 - Math.min(100, Math.max(0, value)) / 100) * (CHART_H - PAD_Y * 2),
    };
  });
}

const ResourceBar: React.FC<{ label: string; percent: number | null; detail: string }> = ({ label, percent, detail }) => (
  <div className="space-y-1">
    <div className="flex items-baseline justify-between gap-2 text-xs">
      <div className="flex items-baseline gap-2 min-w-0">
        <span className="text-muted">{label}</span>
        <span className={`font-mono font-medium ${textTone(percent)}`}>{formatPct(percent)}</span>
      </div>
      <span className="text-xs font-mono text-faint truncate">{detail}</span>
    </div>
    <div className="h-1.5 w-full rounded-full bg-soft overflow-hidden">
      <div
        className={`h-full rounded-full origin-left transition-transform duration-300 ${barTone(percent)}`}
        style={{ transform: `scaleX(${Math.min(100, Math.max(0, percent ?? 0)) / 100})` }}
      />
    </div>
  </div>
);

/**
 * Системные ресурсы ноды (ЦП, ОЗУ, диск, swap) и график истории за период от часа до года.
 */
export const NodeResources: React.FC<NodeResourcesProps> = ({ server }) => {
  const [range, setRange] = useState<MetricsRange>('24h');
  const [loaded, setLoaded] = useState<{
    key: string;
    points: ServerMetricsPoint[];
    latest: ServerMetricsPoint | null;
    forecast?: ServerResourceForecast;
  }>({
    key: '',
    points: [],
    latest: null,
  });
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const isLocal = server.remote_panel_id === null;
  const requestKey = `${server.id}:${range}:${server.metrics?.recorded_at ?? ''}`;

  useEffect(() => {
    if (!isLocal) return;
    let cancelled = false;
    api
      .getServerMetrics(server.id, range)
      .then((res) => {
        if (cancelled) return;
        setLoaded({ key: requestKey, points: res.points, latest: res.latest, forecast: res.forecast });
      })
      .catch(() => {
        if (!cancelled) setLoaded({ key: requestKey, points: [], latest: null });
      });
    return () => {
      cancelled = true;
    };
  }, [server.id, range, isLocal, requestKey]);

  if (!isLocal) return null;

  const isCurrent = loaded.key === requestKey;
  const loading = !isCurrent;
  const points = isCurrent ? loaded.points : [];
  const latest = server.metrics ?? (isCurrent ? loaded.latest : null);
  const safeHover = hoverIdx !== null && hoverIdx < points.length ? hoverIdx : null;
  const selectedPoint = points[safeHover ?? points.length - 1];
  const active = safeHover !== null ? points[safeHover] : latest;

  const cpuDetail = active
    ? [
        active.cpu_cores ? `${active.cpu_cores} яд.` : null,
        active.load_1m !== null ? `load ${active.load_1m.toFixed(2)}` : null,
      ]
        .filter(Boolean)
        .join(' · ') || '—'
    : 'ожидание опроса';

  const ramDetail =
    active && active.ram_total !== null && active.ram_used !== null && active.ram_free !== null
      ? `${formatBytes(active.ram_used)} / ${formatBytes(active.ram_total)} · своб. ${formatBytes(active.ram_free)}`
      : '—';

  const diskDetail =
    active && active.disk_total !== null && active.disk_used !== null && active.disk_free !== null
      ? `${formatBytes(active.disk_used)} / ${formatBytes(active.disk_total)} · своб. ${formatBytes(active.disk_free)}`
      : '—';

  const swapDetail =
    active && active.swap_total != null && active.swap_used != null && active.swap_free != null
      ? `${formatBytes(active.swap_used)} / ${formatBytes(active.swap_total)} · своб. ${formatBytes(active.swap_free)}`
      : '—';

  const forecast = isCurrent ? loaded.forecast : undefined;
  const forecastMessages: { key: string; text: string; tone: string }[] = [];
  if (forecast) {
    if (forecast.disk.status === 'growing' && forecast.disk.days_to_90 !== null) {
      const days = forecast.disk.days_to_90;
      forecastMessages.push({
        key: 'disk',
        text: forecastText('диска', forecast.disk),
        tone: days <= 7 ? 'text-bad' : days <= 30 ? 'text-warn' : 'text-muted',
      });
    } else if (forecast.disk.status === 'stable') {
      forecastMessages.push({ key: 'disk', text: 'Диск: расход стабильный', tone: 'text-muted' });
    } else if ((range === '30d' || range === '1y') && forecast.disk.status === 'insufficient_data') {
      forecastMessages.push({ key: 'disk', text: 'Недостаточно истории для прогноза диска', tone: 'text-faint' });
    }

    for (const [key, label] of [['ram', 'ОЗУ'], ['cpu', 'ЦП']] as const) {
      const item = forecast[key];
      if (item.status === 'growing' && item.days_to_90 !== null && item.days_to_90 <= 30) {
        forecastMessages.push({
          key,
          text: forecastText(label, item),
          tone: item.days_to_90 <= 7 ? 'text-bad' : 'text-warn',
        });
      }
    }
  }

  const cpuLine = coordinates(points, (p) => p.cpu_percent);
  const ramLine = coordinates(points, (p) => p.ram_percent);
  const diskLine = coordinates(points, (p) => p.disk_percent);
  const thresholdY = PAD_Y + (1 - 0.9) * (CHART_H - PAD_Y * 2);

  const handlePointer = (e: React.MouseEvent<HTMLDivElement>) => {
    if (points.length < 2) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = (e.clientX - rect.left) / Math.max(1, rect.width);
    const idx = Math.min(points.length - 1, Math.max(0, Math.round(ratio * (points.length - 1))));
    setHoverIdx(idx);
  };

  return (
    <section aria-label="Ресурсы сервера" className="bg-paper border border-line rounded-xl p-3.5 space-y-3">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2 text-xs">
          <Activity className="w-3.5 h-3.5 text-muted" />
          <span className="font-medium text-ink">Ресурсы сервера</span>
          {active?.uptime_seconds != null && active.uptime_seconds > 0 && (
            <span className="px-1.5 py-0.5 rounded bg-soft border border-line text-faint font-mono">
              аптайм {formatUptime(active.uptime_seconds)}
            </span>
          )}
          {active?.recorded_at && safeHover !== null && (
            <span className="text-faint font-mono">
              {formatTime(active.recorded_at, range)}
            </span>
          )}
        </div>
        <div className="inline-flex items-center rounded-md bg-card border border-line p-0.5" role="group" aria-label="Период графика" data-guest-ok>
          {RANGES.map((r) => (
            <button
              key={r.id}
              type="button"
              onClick={() => setRange(r.id)}
              aria-pressed={range === r.id}
              className={`px-2 min-h-10 sm:min-h-8 text-xs rounded font-mono transition ${
                range === r.id ? 'bg-brand-soft text-brand font-medium' : 'text-faint hover:text-ink'
              }`}
            >
              {r.label}
            </button>
          ))}
        </div>
      </div>

      {!latest && points.length === 0 ? (
        <p className="text-xs text-faint">
          {loading ? 'Загрузка статистики…' : 'Статистика ЦП, ОЗУ и диска появится после следующего опроса ноды.'}
        </p>
      ) : (
        <>
          <div className="space-y-2.5">
            <ResourceBar label="ЦП" percent={active?.cpu_percent ?? null} detail={cpuDetail} />
            <ResourceBar label="ОЗУ" percent={active?.ram_percent ?? null} detail={ramDetail} />
            <ResourceBar label="Диск" percent={active?.disk_percent ?? null} detail={diskDetail} />
            {active?.swap_total != null && active.swap_total > 0 && (
              <ResourceBar label="Swap" percent={active.swap_percent ?? null} detail={swapDetail} />
            )}
          </div>

          {points.length >= 2 ? (
            <div className="pt-2 border-t border-line/70 space-y-1.5">
              <div className="relative focus-within:ring-2 focus-within:ring-brand"
                onMouseMove={handlePointer} onMouseLeave={() => setHoverIdx(null)}>
                <input type="range" className="sr-only" data-guest-ok aria-label="Замер ресурсов"
                  min={0} max={points.length - 1} value={safeHover ?? points.length - 1}
                  aria-valuetext={`${formatTime(selectedPoint.recorded_at, range)}, ЦП ${selectedPoint.cpu_percent ?? '—'}%, ОЗУ ${selectedPoint.ram_percent ?? '—'}%, диск ${selectedPoint.disk_percent ?? '—'}%`}
                  onChange={e => setHoverIdx(e.currentTarget.valueAsNumber)}
                  onBlur={() => setHoverIdx(null)} />
                <svg
                  viewBox={`0 0 ${CHART_W} ${CHART_H}`}
                  preserveAspectRatio="none"
                  className="w-full h-36 block select-none"
                  role="img"
                  aria-label="График загрузки ЦП, ОЗУ и диска"
                >
                  {/* Сетка 50% и порог тревоги 90% */}
                  <line vectorEffect="non-scaling-stroke" x1={PAD_X} x2={CHART_W - PAD_X} y1={CHART_H / 2} y2={CHART_H / 2} stroke="var(--color-line)" strokeWidth="1" />
                  <line vectorEffect="non-scaling-stroke"
                    x1={PAD_X}
                    x2={CHART_W - PAD_X}
                    y1={thresholdY}
                    y2={thresholdY}
                    stroke="var(--color-bad)"
                    strokeOpacity="0.35"
                    strokeDasharray="3 3"
                    strokeWidth="1"
                  />

                  <MetricCurve points={diskLine} color="var(--color-warn)" baseline={CHART_H - PAD_Y} />
                  <MetricCurve points={ramLine} color="var(--color-violet)" baseline={CHART_H - PAD_Y} />
                  <MetricCurve points={cpuLine} color="var(--color-brand)" baseline={CHART_H - PAD_Y} />
                  {safeHover !== null && (
                    <line vectorEffect="non-scaling-stroke"
                      x1={PAD_X + (safeHover / (points.length - 1)) * (CHART_W - PAD_X * 2)}
                      x2={PAD_X + (safeHover / (points.length - 1)) * (CHART_W - PAD_X * 2)}
                      y1={PAD_Y}
                      y2={CHART_H - PAD_Y}
                      stroke="var(--color-muted)"
                      strokeOpacity="0.45"
                      strokeWidth="1"
                    />
                  )}
                </svg>
              </div>

              <div className="flex items-center justify-between text-xs text-faint font-mono">
                <div className="flex items-center gap-3">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2 h-0.5 rounded-full bg-brand" />ЦП
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2 h-0.5 rounded-full bg-violet" />ОЗУ
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2 h-0.5 rounded-full bg-warn" />Диск
                  </span>
                </div>
                <span>
                  {formatTime(points[0].recorded_at, range)} – {formatTime(points[points.length - 1].recorded_at, range)}
                </span>
              </div>
            </div>
          ) : (
            <p className="text-xs text-faint pt-1 border-t border-line/70">
              График появится после нескольких опросов ноды.
            </p>
          )}

          {forecastMessages.length > 0 && (
            <div className="pt-2 border-t border-line/70 space-y-1" aria-label="Прогноз ресурсов">
              {forecastMessages.map((message) => (
                <p key={message.key} className={`text-xs ${message.tone}`}>
                  {message.text}
                </p>
              ))}
            </div>
          )}
        </>
      )}
    </section>
  );
};
