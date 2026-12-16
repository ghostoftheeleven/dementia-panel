import { useEffect, useState } from 'react';
import { api } from '../api';
import type { PanelOperation } from '../api/servers';
import { useFeedback } from './ui/feedback-context';

const names = { backup: 'Резервная копия', verify: 'Проверка основной копии', mirror: 'Проверка зеркала', update: 'Обновление панели' };
const phases = { preparing: 'Подготовка', upload: 'Загрузка архива', rotation: 'Ротация', download: 'Скачивание и проверка', restore: 'Пробное восстановление' };
const states = { running: 'Выполняется', review: 'Требуется проверка', failed: 'Ошибка', warning: 'Есть предупреждения', success: 'Готово', rolled_back: 'Выполнен откат' };

export function PanelOperations() {
  const [rows, setRows] = useState<PanelOperation[]>([]);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [revision, refresh] = useState(0);
  const { confirm, toast } = useFeedback();
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      let delay = 15000;
      try {
        const items = await api.getPanelOperations();
        if (stopped) return;
        setRows(items);
        setError(false);
        if (items.some(row => row.state === 'running')) delay = 2000;
      } catch {
        if (!stopped) setError(true);
      } finally {
        if (!stopped) timer = setTimeout(load, delay);
      }
    }
    void load();
    return () => { stopped = true; clearTimeout(timer); };
  }, [revision]);

  const retry = async (mirror: boolean) => {
    if (!await confirm({
      title: 'Повторить проверку?',
      message: `Панель скачает последнюю копию из текущего ${mirror ? 'зеркала' : 'основного хранилища'} и проверит её во временном каталоге. Рабочие данные сохранятся.`,
      confirmLabel: 'Проверить',
    })) return;
    setBusy(true);
    refresh(value => value + 1);
    try {
      await api.verifyBackup(mirror);
      toast('Проверка пройдена', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Ошибка проверки', 'error');
    } finally {
      setBusy(false);
      refresh(value => value + 1);
    }
  };

  if (!rows.length && !error) return null;
  return <section className="rounded-xl border border-line bg-card p-4">
    <h2 className="font-semibold">Копии, проверки и обновление панели</h2>
    {error && <p role="alert" className="text-bad">Не удалось обновить операции панели. Повтор через 15 секунд.</p>}
    <ul className="mt-2 max-h-80 overflow-y-auto divide-y divide-line">
      {rows.map((row, i) => {
        const needsReview = row.state === 'review' || row.state === 'failed';
        return <li key={row.kind + row.started_at + i} className="flex flex-wrap items-center justify-between gap-2 py-3">
          <div>
            <div>{names[row.kind]} {row.to}</div>
            <div className="font-mono text-xs text-muted">
              {row.started_at && new Date(row.started_at).toLocaleString('ru-RU')}
              {row.finished_at && row.started_at && ` · ${Math.max(0, Math.round((Date.parse(row.finished_at) - Date.parse(row.started_at)) / 1000))} с`}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <span className={row.state === 'success' ? 'text-ok' : row.state === 'failed' ? 'text-bad' : row.state === 'running' ? 'text-info' : 'text-warn'}>
              {row.phase ? phases[row.phase] : states[row.state]}
            </span>
            {needsReview && (row.kind === 'verify' || row.kind === 'mirror') &&
              <button disabled={busy || rows.some(item => item.state === 'running')} onClick={() => void retry(row.kind === 'mirror')}
                className="rounded-lg border border-line btn-press px-3 py-2">Повторить проверку</button>}
          </div>
        </li>;
      })}
    </ul>
  </section>;
}
