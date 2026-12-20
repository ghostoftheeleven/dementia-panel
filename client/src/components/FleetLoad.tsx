import { fleetLoad } from '../serverHealth';
import type { Server } from '../types';

export function FleetLoad({ servers, now }: { servers: Server[]; now: number }) {
  const { online, cpu, cpuCount, ram, ramCount, disk, diskCount } = fleetLoad(servers, now);
  const metrics = [
    { label: 'ЦП', value: cpu, count: cpuCount, color: 'text-brand' },
    { label: 'ОЗУ', value: ram, count: ramCount, color: 'text-violet' },
    { label: 'Диск', value: disk, count: diskCount, color: 'text-warn' },
  ];
  return <a href="#/servers" className="fleet-load bg-card border border-line rounded-2xl p-5 hover:border-brand/50">
    <h2 className="font-semibold text-lg">Средняя нагрузка</h2>
    <div className="relative grid place-items-center">
      <svg viewBox="0 0 200 200" className="w-full max-w-48" aria-hidden="true">
        {metrics.map(({ label, value, color }, i) => (
          <g key={label} fill="none" strokeWidth="11" transform="rotate(-90 100 100)">
            <circle cx="100" cy="100" r={92 - i * 18} className="stroke-line" />
            {value !== null && value > 0 && <circle cx="100" cy="100" r={92 - i * 18} pathLength="100"
              stroke="currentColor" className={color} strokeDasharray={`${Math.min(100, value)} 100`} strokeLinecap="round" />}
          </g>
        ))}
      </svg>
      <div className="absolute text-center">
        <strong className="text-xl sm:text-3xl">{online}</strong>
        <span className="block text-xs text-muted">в сети</span>
      </div>
    </div>
    <div className="space-y-3">
      {!cpuCount && !ramCount && !diskCount && <p className="text-xs text-muted">Нет замеров</p>}
      {metrics.map(({ label, value, count, color }) =>
        <div key={label} className="flex items-center gap-2 text-sm">
          <span className={`size-2 rounded-full bg-current ${color}`} />
          <span>{label} </span>
          <span className="order-last ml-auto font-mono">{value == null ? '—' : `${value}%`}</span>
          <span className="text-xs text-muted" title="Серверов со свежими замерами">{count}/{servers.length}</span>
        </div>)}
    </div>
  </a>;
}
