import { Bell, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '../api';
import { usePeriodicRead } from '../hooks/usePeriodicRead';
import { usePreference } from '../hooks/usePreference';
import { eventLink } from '../overview';
import type { PanelEvent } from '../types';
import { parseServerDate } from '../utils';
import { ModalShell } from './ui/Modal';

const readEvents = () => api.getEvents({ limit: 200 });

function groupNotices(events: PanelEvent[]) {
  const groups = new Map<string, { event: PanelEvent; count: number }>();
  for (const event of events) {
    if (event.level === 'info') continue;
    const key = JSON.stringify([event.level, event.type, event.entity_kind, event.entity_id ?? event.message]);
    const group = groups.get(key);
    if (group) group.count++;
    else groups.set(key, { event, count: 1 });
  }
  return Array.from(groups.values());
}

export function Inbox({ owner }: { owner: string }) {
  const [open, setOpen] = useState(false);
  const { data, error, reload } = usePeriodicRead(readEvents);
  const [marks, setMarks] = usePreference<Record<number, number>>(`dementia.inbox.${owner}`, {},
    value => typeof value === 'object' && !Array.isArray(value) && Object.values(value).every(Number.isFinite));
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const pending = Object.values(marks).filter(t => t > now);
    if (!pending.length) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.max(0, Math.min(...pending) - Date.now()));
    return () => clearTimeout(timer);
  }, [now, marks]);
  const groups = groupNotices(data?.items ?? []);
  const visible = groups.filter(({ event }) => !(marks[event.id] > now));
  const unread = visible.filter(({ event }) => marks[event.id] !== -1);
  const mark = (events: PanelEvent[], value: number) => {
    const next: Record<number, number> = {};
    for (const { event } of groups) if (marks[event.id]) next[event.id] = marks[event.id];
    for (const event of events) next[event.id] = value;
    setMarks(next);
  };
  return <>
    <button aria-label={`Уведомления: ${unread.length} непрочитанных`} className="relative grid place-items-center size-10 rounded-lg text-muted hover:bg-soft hover:text-ink"
      onClick={() => { setOpen(true); reload(); }}>
      <Bell size={18} />
      {unread.length > 0 && <span className="absolute right-0 top-0 text-xs rounded-full px-1 bg-warn text-on-accent">{unread.length}</span>}
    </button>
    {open && <ModalShell label="Уведомления" onClose={() => setOpen(false)}>
      <section className="bg-card border border-line rounded-2xl p-4 w-full max-w-xl max-h-[85dvh] overflow-y-auto text-sm">
        <div className="flex items-center justify-between"><h2 className="font-semibold">Уведомления</h2>
          <button aria-label="Закрыть уведомления" className="size-10 grid place-items-center" onClick={() => setOpen(false)}><X size={18} /></button>
        </div>
        <p className="text-xs text-muted">Предупреждения и ошибки из последних 200 событий. Отложено: {groups.length - visible.length}.</p>
        <div className="flex gap-4 text-xs items-center">
          <button className="min-h-10 disabled:text-faint" disabled={!unread.length} onClick={() => mark(unread.map(g => g.event), -1)}>Прочитать все</button>
          <a href="#/events" onClick={() => setOpen(false)}>Журнал событий</a>
        </div>
        {error && <p role="alert" className="text-bad">{error}</p>}
        {!error && !visible.length && <p className="py-5 text-muted">{data ? 'Нет активных уведомлений' : 'Загрузка…'}</p>}
        {visible.map(({ event, count }) => <article key={event.id} className="border-t border-line pt-3">
          <div className="flex justify-between gap-2 text-xs text-muted">
            <span className={event.level === 'error' ? 'text-bad' : 'text-warn'}>{event.level === 'error' ? 'Ошибка' : 'Предупреждение'}{count > 1 && ` × ${count}`}</span>
            {parseServerDate(event.created_at).toLocaleString('ru-RU')}
          </div>
          <a className={`block break-words mt-1 ${marks[event.id] === -1 ? 'text-muted' : 'font-medium'}`} href={eventLink(event)}
            onClick={() => { mark([event], -1); setOpen(false); }}>{event.message}</a>
          <div className="flex gap-4 text-xs text-muted">
            <button className="min-h-10" onClick={() => mark([event], marks[event.id] === -1 ? 0 : -1)}>{marks[event.id] === -1 ? 'Вернуть в новые' : 'Прочитано'}</button>
            {[1, 24].map(h => <button className="min-h-10" key={h} onClick={() => mark([event], Date.now() + h * 3600000)}>На {h} ч</button>)}
          </div>
        </article>)}
      </section>
    </ModalShell>}
  </>;
}
