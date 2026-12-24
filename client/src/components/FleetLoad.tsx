import { fleetLoad } from '../serverHealth';
import type { Server } from '../types';

export function FleetLoad({ servers, now }: { servers: Server[]; now: number }) {
  const load = fleetLoad(servers, now);
  const metrics = [
    ['ЦП', load.cpu, load.cpuCount, 'text-brand'],
    ['ОЗУ', load.ram, load.ramCount, 'text-violet'],
    ['Диск', load.disk, load.diskCount, 'text-warn'],
  ] as const;
  return <a href="#/servers" className="fleet-load block bg-card border border-line rounded-xl hover:border-brand/50">
    <h2 className="font-semibold text-lg p-4">Средняя нагрузка</h2>
    <div className="fleet-readings">
      {metrics.map(([label, value, count, color]) => <div key={label} className="p-4">
        <div className="flex gap-3 items-baseline text-sm">
          {label} <strong className={`text-xl font-mono ${color}`}>{value == null ? '—' : `${value}%`}</strong>
          <span className="ml-auto text-muted text-xs" title="Серверов со свежими замерами">{count}/{servers.length}</span>
        </div>
        <div className="strata-meter mt-3 bg-soft-2">
          <div className={`h-full bg-current ${color}`} style={{ width: `${Math.max(0, Math.min(value ?? 0, 100))}%` }} />
        </div>
      </div>)}
    </div>
  </a>;
}
