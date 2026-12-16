import { useEffect, useState } from 'react';
import { api } from '../api';
import type { MonitorRevision } from '../api/uptime';
import { parseServerDate } from '../utils';
import { useFeedback } from './ui/feedback-context';

export function MonitorHistory({ reload }: { reload: () => Promise<void> }) {
  const [mode, setMode] = useState<'history' | 'trash' | null>(null);
  const [rows, setRows] = useState<MonitorRevision[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { confirm, toast } = useFeedback();
  useEffect(() => {
    if (!mode) return;
    let stopped = false;
    api.getMonitorRevisions(mode === 'trash').then(data => {
      if (!stopped) setRows(data);
    }).catch(err => { if (!stopped) setError(err.message); });
    return () => { stopped = true; };
  }, [mode]);
  async function restore(row: MonitorRevision) {
    if (!await confirm({
      title: `Восстановить «${row.name}»?`,
      message: row.removed ? 'Будет создана новая проверка на паузе, без истории замеров. Если сервер удалён, привязка будет снята.'
        : `Все настройки проверки №${row.monitor_id} вернутся к состоянию перед изменением от ${parseServerDate(row.created_at).toLocaleString('ru-RU')}. Это может возобновить опрос. Текущие настройки сохранятся в истории.`,
      confirmLabel: 'Восстановить',
    })) return;
    setBusy(true);
    try {
      await api.restoreMonitor(row.id);
      setMode(null);
      await reload();
      toast('Настройки проверки восстановлены', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Ошибка восстановления', 'error');
    } finally { setBusy(false); }
  }
  return <section className="text-xs">
    <div className="flex gap-2">
      {(['history', 'trash'] as const).map(tab => <button key={tab} disabled={busy} aria-pressed={mode === tab}
        onClick={() => { setRows(undefined); setError(''); setMode(tab === mode ? null : tab); }}
        className="min-h-10 rounded-lg px-3 border border-line aria-pressed:bg-soft">
        {tab === 'history' ? 'История настроек' : 'Корзина'}
      </button>)}
    </div>
    {mode && <div className="mt-3 rounded-xl bg-card border border-line p-4">
      <p className="text-muted">До 100 последних записей за 30 дней. Адреса и ключевые слова в списке скрыты.</p>
      {error ? <p role="alert" className="text-bad mt-2">{error}</p> : !rows?.length && <p className="mt-2">{rows ? 'Записей нет.' : 'Загрузка…'}</p>}
      {rows?.map(r => <div key={r.id} className="flex items-center justify-between gap-3 flex-wrap mt-3 pt-3 border-t border-line">
        <div className="space-y-1 break-words min-w-0"><p>{r.name} · №{r.monitor_id}</p>
          <p className="text-muted">{parseServerDate(r.created_at).toLocaleString('ru-RU')} · {r.actor}</p>
          {!r.removed && <p>Изменено: {r.fields}</p>}
        </div>
        <button disabled={busy} onClick={() => void restore(r)} className="min-h-10 bg-soft px-3 rounded-lg btn-press">Восстановить</button>
      </div>)}
    </div>}
  </section>;
}
