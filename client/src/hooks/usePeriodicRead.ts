import { useEffect, useState } from 'react';

export function usePeriodicRead<T>(read: () => Promise<T>, interval = 60_000) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const result = await read();
        if (!stopped) { setData(result); setError(''); }
      } catch (err) {
        if (!stopped) setError(err instanceof Error ? err.message : 'Ошибка обновления');
      } finally {
        if (!stopped) timer = setTimeout(load, interval);
      }
    }
    void load();
    return () => { stopped = true; clearTimeout(timer); };
  }, [read, interval, revision]);
  return { data, error, reload: () => setRevision(n => n + 1) };
}
