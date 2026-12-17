import { Button, Field } from './ui/Controls';
import { PanelOperations } from './PanelOperations';
import { useEffect, useState } from 'react';
import { api } from '../api';
import type { SyncJob } from '../api/servers';
import type { Server } from '../types';
import { useFeedback } from './ui/feedback-context';

const labels = { queued: 'В очереди', running: 'Выполняется', done: 'Готово', failed: 'Ошибка', cancelled: 'Отменено' };

export default function OperationsView({ servers }: { servers: Server[] }) {
  const [jobs, setJobs] = useState<SyncJob[]>([]);
  const [selected, setSelected] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [revision, refresh] = useState(0);
  const { confirm, toast } = useFeedback();
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      let delay = 15000;
      try {
        const rows = await api.getSyncJobs();
        if (stopped) return;
        setJobs(rows);
        setError('');
        if (rows.some(row => !row.finished_at)) delay = 2000;
      } catch {
        if (!stopped) setError('Не удалось обновить историю. Повтор через 15 секунд.');
      } finally {
        if (!stopped) timer = setTimeout(load, delay);
      }
    }
    void load();
    return () => { stopped = true; clearTimeout(timer); };
  }, [revision]);

  const [query, setQuery] = useState('');
  const available = servers.filter(s => s.status !== 'uninstalled');
  const needle = query.trim().toLowerCase();
  const matches = available.filter(s => [s.name, s.host].some(value => value?.toLowerCase().includes(needle)));
  const byId = new Map(available.map(s => [s.id, s]));
  const blocked = busy || jobs.some(job => !job.finished_at);
  const start = async (ids: number[]) => {
    const targets = ids.flatMap(id => byId.get(id) ?? []);
    if (!targets.length || blocked) return;
    const count = targets.reduce((sum, s) => sum + (s.client_count ?? 0), 0);
    const names = targets.slice(0, 10).map(s => s.host ? `${s.name} (${s.host})` : s.name).join(', ');
    const rest = targets.length > 10 ? ` и ещё ${targets.length - 10}` : '';
    if (!await confirm({
      title: 'Синхронизация нод',
      message: `Будет применена конфигурация из панели. Нод — ${targets.length}, клиентских записей — ${count}. Автоматического отката нет.\n${names}${rest}`,
      confirmLabel: 'Запустить',
    })) return;
    setBusy(true);
    try {
      const job = await api.enqueueSync(targets.map(s => s.id));
      setSelected([]);
      toast(`Задание №${job.id} принято`, 'success');
      refresh(n => n + 1);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Не удалось создать задание', 'error');
    } finally {
      setBusy(false);
    }
  };
  const targets = selected.filter(id => byId.has(id));
  const cancel = async (id: number) => {
    if (!await confirm({ title: 'Остановить очередь?', message: 'Уже запущенные операции завершатся. Остальные ноды не будут синхронизированы.', confirmLabel: 'Остановить очередь' })) return;
    setBusy(true);
    try {
      const result = await api.cancelSync(id);
      toast(`Снято с очереди: ${result.cancelled}`, 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Не удалось остановить очередь', 'error');
    } finally {
      setBusy(false);
      refresh(n => n + 1);
    }
  };
  return <section className="space-y-4 text-sm text-ink">
    <PanelOperations />
    <div className="rounded-xl border border-line bg-card p-4 space-y-3">
      <h2 className="font-semibold">Фоновая синхронизация</h2>
      <p className="text-muted">Можно закрыть вкладку. Одновременно обрабатываются до трёх нод.</p>
      {available.length > 0 && <Field type="search" aria-label="Поиск нод" placeholder="Имя или адрес сервера"
        value={query} onChange={event => setQuery(event.target.value)} />}
      {available.length > 0 && !matches.length && <p role="status">Ничего не найдено</p>}
      {available.length ? <div className="grid md:grid-cols-2 max-h-60 overflow-y-auto gap-2">
        {matches.map(s => <label key={s.id} className="flex gap-2 items-center min-h-10">
          <input type="checkbox" disabled={targets.length >= 1000 && !selected.includes(s.id)} checked={selected.includes(s.id)} onChange={e => setSelected(e.target.checked ? [...selected, s.id] : selected.filter(id => id !== s.id))} />
          <span className="min-w-0 wrap-anywhere">{s.name}<span className="block font-mono text-xs text-muted">{s.host}</span></span>
        </label>)}
      </div> : <p>Нет нод с установленным VPN.</p>}
      <div className="flex flex-wrap gap-3">
        <Button disabled={!targets.length && !matches.length} onClick={() => setSelected(targets.length ? [] : matches.map(s => s.id).slice(0, 1000))}>
          {targets.length ? 'Сбросить' : needle ? 'Выбрать найденные (до 1000)' : 'Выбрать все (до 1000)'}
        </Button>
        <Button tone="primary" disabled={blocked || !targets.length || targets.length > 1000} onClick={() => void start(targets)}>Проверить и запустить ({targets.length})</Button>
      </div>
    </div>
    {error && <p role="alert" className="text-bad">{error}</p>}
    <h2 className="font-semibold">Последние задания</h2>
    {!jobs.length && !error && <p className="text-muted">История пока пуста.</p>}
    {jobs.map(job => {
      const failed = job.items.filter(i => i.state === 'failed');
      const retry = failed.map(i => i.server_id).filter(id => byId.has(id));
      const done = job.items.filter(i => i.state === 'done').length;
      const cancelled = job.items.filter(i => i.state === 'cancelled').length;
      const processed = done + failed.length + cancelled;
      return <details key={job.id} className="rounded-xl border border-line bg-card p-4">
        <summary className="cursor-pointer break-words">№{job.id}, {new Date(job.created_at).toLocaleString('ru-RU')}, {job.actor}, {job.finished_at ? 'Завершено' : 'В работе'}, успешно {done}/{job.items.length}, ошибок {failed.length}, отменено {cancelled}
          <progress aria-label={`Ход задания №${job.id}`} className="mt-2 block h-1.5 w-full accent-ok" value={processed} max={job.items.length} />
        </summary>
        {job.finished_at && <p className="text-xs text-muted py-2">Завершено: {new Date(job.finished_at).toLocaleString('ru-RU')}</p>}
        {job.items.some(i => i.state === 'queued') && <button className="rounded-lg border border-line text-warn px-3 py-2 mt-3" disabled={busy} onClick={() => void cancel(job.id)}>Остановить очередь</button>}
        {job.items.map(i => <div key={i.server_id} className="flex flex-wrap gap-2 justify-between border-t border-line py-2 mt-2">
          <span>{byId.get(i.server_id)?.name ?? `Нода №${i.server_id}`}</span>
          <span className={i.error ? 'text-bad' : 'text-muted'}>{i.error ?? labels[i.state]}</span>
        </div>)}
        {retry.length > 0 && <button className="rounded-lg btn-press border border-line px-3 py-2" disabled={blocked} onClick={() => void start(retry)}>Повторить неудачные ({retry.length})</button>}
      </details>;
    })}
  </section>;
}
