import React, { useEffect, useMemo, useState } from 'react';
import { BarChart2, X } from 'lucide-react';
import type {
  MetricsRange,
  Server,
  ServerMetricsComparison,
  ServerMetricsComparisonItem,
  ServerMetricsPoint,
} from '../types';
import { api } from '../api';
import { countryName } from '../utils';
import { ModalShell } from './ui/Modal';

interface ServerMetricsCompareModalProps {
  servers: Server[];
  onClose: () => void;
}

type CompareMetric = 'cpu' | 'ram' | 'disk';

const RANGES: { id: MetricsRange; label: string }[] = [
  { id: '1h', label: '1ч' },
  { id: '6h', label: '6ч' },
  { id: '24h', label: '24ч' },
  { id: '7d', label: '7д' },
  { id: '30d', label: '30д' },
  { id: '1y', label: '1г' },
];

const METRICS: Record<CompareMetric, {
  label: string;
  pointKey: 'cpu_percent' | 'ram_percent' | 'disk_percent';
  avgKey: 'cpu_avg' | 'ram_avg' | 'disk_avg';
  maxKey: 'cpu_max' | 'ram_max' | 'disk_max';
}> = {
  cpu: { label: 'ЦП', pointKey: 'cpu_percent', avgKey: 'cpu_avg', maxKey: 'cpu_max' },
  ram: { label: 'ОЗУ', pointKey: 'ram_percent', avgKey: 'ram_avg', maxKey: 'ram_max' },
  disk: { label: 'Диск', pointKey: 'disk_percent', avgKey: 'disk_avg', maxKey: 'disk_max' },
};

const LINE_COLORS = [
  'var(--color-brand)',
  'var(--color-violet)',
  'var(--color-info)',
  'var(--color-warn)',
  'var(--color-bad)',
  'var(--color-ink)',
];

const CHART_W = 640;
const CHART_H = 220;
const PAD_X = 34;
const PAD_Y = 14;
const PAD_BOTTOM = 24;

function formatPct(value: number | null | undefined): string {
  return value === null || value === undefined ? '—' : `${value.toFixed(1)}%`;
}

function toTimestamp(isoUtc: string): number {
  const normalized = isoUtc.includes('T') ? isoUtc : `${isoUtc.replace(' ', 'T')}Z`;
  return new Date(normalized).getTime();
}

function formatTime(isoUtc: string, range: MetricsRange): string {
  const d = new Date(toTimestamp(isoUtc));
  if (Number.isNaN(d.getTime())) return isoUtc;
  if (range === '1y') {
    return d.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: '2-digit' });
  }
  if (range === '7d' || range === '30d') {
    return d.toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  }
  return d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
}

function formatTimestamp(timestamp: number, range: MetricsRange): string {
  return formatTime(new Date(timestamp).toISOString(), range);
}

function formatUptime(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || seconds <= 0) return '—';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 1) return 'менее минуты';
  if (minutes < 60) return `${minutes} мин`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} ч`;
  const days = Math.floor(hours / 24);
  const restHours = hours % 24;
  return restHours > 0 ? `${days} д ${restHours} ч` : `${days} д`;
}

function diskForecastCompact(item: ServerMetricsComparisonItem): string {
  const disk = item.forecast.disk;
  if (disk.status === 'growing' && disk.days_to_90 !== null) return `90% через ~${Math.max(0, Math.round(disk.days_to_90))} д`;
  if (disk.status === 'stable') return 'стабильный';
  return 'нет данных';
}

function chartY(percent: number): number {
  return PAD_Y + (1 - Math.min(100, Math.max(0, percent)) / 100) * (CHART_H - PAD_Y - PAD_BOTTOM);
}

function buildSegments(
  points: ServerMetricsPoint[],
  getter: (point: ServerMetricsPoint) => number | null,
  minTime: number,
  maxTime: number,
): string[] {
  if (points.length < 2) return [];
  const span = Math.max(1, maxTime - minTime);
  const innerW = CHART_W - PAD_X * 2;
  const segments: string[] = [];
  let current: string[] = [];

  points.forEach((point, index) => {
    const value = getter(point);
    if (value === null) {
      if (current.length > 1) segments.push(current.join(' '));
      current = [];
      return;
    }
    const timestamp = toTimestamp(point.recorded_at);
    const ratio = Number.isNaN(timestamp) ? index / (points.length - 1) : (timestamp - minTime) / span;
    const x = PAD_X + ratio * innerW;
    const y = chartY(value);
    current.push(`${x.toFixed(1)},${y.toFixed(1)}`);
  });
  if (current.length > 1) segments.push(current.join(' '));
  return segments;
}

/** Сравнение ресурсов нескольких локальных серверов на общем графике 0–100%. */
export const ServerMetricsCompareModal: React.FC<ServerMetricsCompareModalProps> = ({ servers, onClose }) => {
  const localServers = useMemo(() => servers.filter((server) => server.remote_panel_id === null), [servers]);
  const [selectedIds, setSelectedIds] = useState<number[]>(() => localServers.slice(0, 4).map((server) => server.id));
  const [metric, setMetric] = useState<CompareMetric>('cpu');
  const [range, setRange] = useState<MetricsRange>('24h');
  const [requestVersion, setRequestVersion] = useState(0);
  const [result, setResult] = useState<{ key: string; data: ServerMetricsComparison } | null>(null);
  const [error, setError] = useState<{ key: string; message: string } | null>(null);

  const selectedKey = `${range}:${selectedIds.join(',')}:${requestVersion}`;
  useEffect(() => {
    if (selectedIds.length === 0) return;
    let cancelled = false;
    api
      .compareServerMetrics(selectedIds, range)
      .then((data) => {
        if (!cancelled) setResult({ key: selectedKey, data });
      })
      .catch((err: any) => {
        if (!cancelled) setError({ key: selectedKey, message: err?.message || 'Не удалось загрузить сравнение ресурсов' });
      });
    return () => {
      cancelled = true;
    };
  }, [selectedIds, range, selectedKey]);

  const comparison = result?.key === selectedKey ? result.data : null;
  const errorMessage = error?.key === selectedKey ? error.message : null;
  const loading = selectedIds.length > 0 && !comparison && !errorMessage;

  const toggleServer = (id: number) => {
    setSelectedIds((prev) => {
      if (prev.includes(id)) return prev.filter((item) => item !== id);
      if (prev.length >= 6) return prev;
      return [...prev, id];
    });
  };

  const metricConfig = METRICS[metric];
  const comparedServers = comparison?.servers.filter((item) => selectedIds.includes(item.server_id)) ?? [];
  const timestamps = comparedServers.flatMap((item) => item.points.map((point) => toTimestamp(point.recorded_at))).filter((value) => !Number.isNaN(value));
  const minTime = timestamps.length > 0 ? Math.min(...timestamps) : 0;
  const maxTime = timestamps.length > 0 ? Math.max(...timestamps) : 1;

  return (
    <ModalShell label="Сравнение ресурсов серверов" onClose={onClose}>
      <div className="bg-card border border-line rounded-2xl w-full max-w-5xl shadow-pop overflow-hidden flex flex-col max-h-[90vh]">
        <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-line shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="p-2 rounded-lg bg-info-soft text-info shrink-0">
              <BarChart2 className="w-4 h-4" />
            </span>
            <div className="min-w-0">
              <h2 className="text-base font-semibold text-ink truncate">Сравнение ресурсов серверов</h2>
              <p className="text-xs text-faint">Общая шкала от 0 до 100%, порог 90%</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Закрыть сравнение"
            className="p-2 rounded-lg text-muted hover:text-ink hover:bg-soft transition"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 sm:p-5 space-y-4 overflow-y-auto">
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="text-muted">Серверы для сравнения</span>
              <span className="font-mono text-faint">{selectedIds.length}/6</span>
            </div>
            <div className="flex flex-wrap gap-1.5" aria-label="Выбор серверов для сравнения">
              {localServers.map((server) => {
                const checked = selectedIds.includes(server.id);
                const disabled = !checked && selectedIds.length >= 6;
                return (
                  <button
                    key={server.id}
                    type="button"
                    role="checkbox"
                    aria-checked={checked}
                    disabled={disabled}
                    title={disabled ? 'Можно сравнить не больше 6 серверов' : server.name}
                    onClick={() => toggleServer(server.id)}
                    className={`px-2.5 py-1.5 rounded-lg border text-xs transition btn-press disabled:opacity-40 ${
                      checked ? 'bg-soft-2 border-brand/50 text-ink font-medium' : 'bg-paper border-line text-muted hover:text-ink'
                    }`}
                  >
                    {server.name}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <div className="inline-flex rounded-lg bg-paper border border-line p-0.5" role="group" aria-label="Метрика сравнения">
              {(Object.keys(METRICS) as CompareMetric[]).map((id) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={metric === id}
                  onClick={() => setMetric(id)}
                  className={`px-3 py-1.5 text-xs rounded-md transition ${
                    metric === id ? 'bg-brand-soft text-brand font-medium' : 'text-muted hover:text-ink'
                  }`}
                >
                  {METRICS[id].label}
                </button>
              ))}
            </div>
            <div className="inline-flex rounded-lg bg-paper border border-line p-0.5 overflow-x-auto max-w-full" role="group" aria-label="Период сравнения">
              {RANGES.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={range === item.id}
                  onClick={() => setRange(item.id)}
                  className={`px-2.5 py-1.5 text-xs rounded-md font-mono transition shrink-0 ${
                    range === item.id ? 'bg-brand-soft text-brand font-medium' : 'text-muted hover:text-ink'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>

          {selectedIds.length === 0 ? (
            <p className="bg-paper border border-line rounded-xl p-4 text-xs text-muted">Выберите хотя бы один сервер для сравнения.</p>
          ) : errorMessage ? (
            <div className="bg-paper border border-line rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
              <p role="alert" className="text-xs text-bad">{errorMessage}</p>
              <button
                type="button"
                onClick={() => setRequestVersion((version) => version + 1)}
                className="px-3 py-1.5 rounded-lg bg-soft hover:bg-soft-2 border border-line text-xs font-medium text-ink transition"
              >
                Повторить
              </button>
            </div>
          ) : loading ? (
            <p className="bg-paper border border-line rounded-xl p-4 text-xs text-muted">Загрузка сравнения…</p>
          ) : comparedServers.length === 0 ? (
            <p className="bg-paper border border-line rounded-xl p-4 text-xs text-muted">По выбранным серверам пока нет данных.</p>
          ) : (
            <>
              <div className="bg-paper border border-line rounded-xl p-3 space-y-2">
                <svg
                  viewBox={`0 0 ${CHART_W} ${CHART_H}`}
                  preserveAspectRatio="none"
                  className="w-full h-56 block select-none"
                  role="img"
                  aria-label={`График сравнения: ${metricConfig.label}`}
                >
                  {[0, 50, 90, 100].map((value) => {
                    const y = chartY(value);
                    return (
                      <g key={value}>
                        <line
                          vectorEffect="non-scaling-stroke"
                          x1={PAD_X}
                          x2={CHART_W - PAD_X}
                          y1={y}
                          y2={y}
                          stroke={value === 90 ? 'var(--color-bad)' : 'var(--color-line)'}
                          strokeOpacity={value === 90 ? 0.55 : 1}
                          strokeDasharray={value === 90 ? '4 3' : undefined}
                          strokeWidth="1"
                        />
                        <text x="4" y={y + 3} fill="var(--color-faint)" fontSize="12" fontFamily="monospace">
                          {value}%
                        </text>
                      </g>
                    );
                  })}

                  {comparedServers.map((item, serverIndex) =>
                    buildSegments(item.points, (point) => point[metricConfig.pointKey], minTime, maxTime).map((line, segmentIndex) => (
                      <polyline
                        key={`${item.server_id}:${segmentIndex}`}
                        vectorEffect="non-scaling-stroke"
                        fill="none"
                        stroke={LINE_COLORS[serverIndex % LINE_COLORS.length]}
                        strokeWidth="1.8"
                        strokeLinejoin="round"
                        strokeLinecap="round"
                        points={line}
                      />
                    ))
                  )}
                </svg>

                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-faint font-mono">
                  <div className="flex flex-wrap gap-x-3 gap-y-1.5">
                    {comparedServers.map((item, index) => (
                      <span key={item.server_id} className="inline-flex items-center gap-1.5">
                        <span className="w-2.5 h-0.5 rounded-full" style={{ backgroundColor: LINE_COLORS[index % LINE_COLORS.length] }} />
                        <span className="text-muted">{item.server_name}</span>
                      </span>
                    ))}
                  </div>
                  {timestamps.length > 0 && (
                    <span>{formatTimestamp(minTime, range)} – {formatTimestamp(maxTime, range)}</span>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3" aria-label="Сводка сравнения серверов">
                {comparedServers.map((item, index) => {
                  const current = item.latest?.[metricConfig.pointKey] ?? null;
                  const average = item.summary[metricConfig.avgKey];
                  const peak = item.summary[metricConfig.maxKey];
                  return (
                    <article key={item.server_id} className="bg-paper border border-line rounded-xl p-3.5 space-y-2.5 min-w-0">
                      <div className="flex items-center justify-between gap-2 min-w-0">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: LINE_COLORS[index % LINE_COLORS.length] }} />
                          <h3 className="text-xs font-semibold text-ink truncate">{item.server_name}</h3>
                        </div>
                        {item.country && <span className="text-xs text-faint shrink-0">{countryName(item.country)}</span>}
                      </div>
                      <dl className="grid grid-cols-2 gap-x-3 gap-y-2 text-xs">
                        <div>
                          <dt className="text-faint">Текущее</dt>
                          <dd className="font-mono text-ink mt-0.5">{formatPct(current)}</dd>
                        </div>
                        <div>
                          <dt className="text-faint">Среднее</dt>
                          <dd className="font-mono text-ink mt-0.5">{formatPct(average)}</dd>
                        </div>
                        <div>
                          <dt className="text-faint">Пик</dt>
                          <dd className="font-mono text-ink mt-0.5">{formatPct(peak)}</dd>
                        </div>
                        <div>
                          <dt className="text-faint">Аптайм</dt>
                          <dd className="font-mono text-ink mt-0.5">{formatUptime(item.latest?.uptime_seconds)}</dd>
                        </div>
                        <div className="col-span-2">
                          <dt className="text-faint">Прогноз диска</dt>
                          <dd className={`font-mono mt-0.5 ${item.forecast.disk.status === 'growing' ? 'text-warn' : 'text-muted'}`}>
                            {diskForecastCompact(item)}
                          </dd>
                        </div>
                      </dl>
                    </article>
                  );
                })}
              </div>
            </>
          )}
        </div>
      </div>
    </ModalShell>
  );
};
