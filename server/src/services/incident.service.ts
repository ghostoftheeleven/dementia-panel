import { db } from '../db/index.js';
import { HttpError } from '../utils/http.js';
import type { UptimeMonitorRow } from './uptime.service.js';

export function openIncident(m: UptimeMonitorRow, at: string, silent: boolean): void {
  db.prepare(`INSERT INTO uptime_incidents(monitor_id,server_id,name,opened_at,maintenance,history_after_id)
    VALUES (?,?,?,?,?,?)`).run(m.id, m.server_id, m.name, at, Number(silent), m.history_after_id);
}

export function closeIncident(id: number, reason: 'deleted' | 'changed' | 'recovered', at = new Date().toISOString()): void {
  db.prepare(`UPDATE uptime_incidents SET closed_at=?, reason=?,
    history_until_id=(SELECT COALESCE(MAX(id),0) FROM uptime_checks)
    WHERE monitor_id=? AND closed_at IS NULL`)
    .run(at, reason, id);
}

export function incidents(offset: number, open: boolean) {
  if (!Number.isSafeInteger(offset) || offset < 0) throw new HttpError(400, 'Некорректное смещение');
  const from = 'FROM uptime_incidents' + (open ? ' WHERE closed_at IS NULL' : '');
  const items = db.prepare(`SELECT id,monitor_id,name,opened_at,closed_at,maintenance,reason ${from}
    ORDER BY id DESC LIMIT 20 OFFSET ?`).all(offset);
  return { items, total: db.prepare(`SELECT count(*) AS n ${from}`).get()!.n };
}

export function timeline(id: number) {
  const row = db.prepare('SELECT * FROM uptime_incidents WHERE id=?').get(id);
  if (!row) throw new HttpError(404, 'Инцидент не найден');
  const start = new Date(Date.parse(String(row.opened_at)) - 300_000).toISOString();
  const end = row.closed_at ?? new Date().toISOString();
  // Для длинных сбоев ограничиваем каждый источник отдельно. Границы остаются всегда.
  return db.prepare(`
    WITH checks AS (
      SELECT checked_at AS at,'check' AS kind,status AS state FROM uptime_checks
      WHERE monitor_id=$monitor AND id > $after AND ($until IS NULL OR id <= $until)
        AND checked_at BETWEEN $start AND $end ORDER BY id DESC LIMIT 100
    ), related AS (
      SELECT strftime('%Y-%m-%dT%H:%M:%fZ',created_at) AS at,'event' AS kind,type AS state FROM events
      WHERE ((entity_kind='server' AND entity_id=$server)
          OR (entity_kind='uptime' AND entity_id=$monitor))
        AND created_at BETWEEN datetime($start) AND datetime($end) ORDER BY id DESC LIMIT 100
    )
    SELECT * FROM checks UNION ALL SELECT * FROM related
    UNION ALL SELECT j.created_at,'sync',i.state FROM sync_items i JOIN sync_jobs j ON j.id=i.job_id
      WHERE i.server_id=$server AND j.created_at BETWEEN $start AND $end
    UNION ALL SELECT opened_at,'incident','opened' FROM uptime_incidents WHERE id=$id
    UNION ALL SELECT closed_at,'incident',reason FROM uptime_incidents WHERE id=$id AND closed_at IS NOT NULL
    ORDER BY at
  `).all({ id, start, end, after: row.history_after_id, until: row.history_until_id,
    server: row.server_id == null ? null : String(row.server_id), monitor: String(row.monitor_id) });
}
