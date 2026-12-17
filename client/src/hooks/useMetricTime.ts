import { useEffect, useState } from 'react';

/** Отметки устаревают даже при разрыве связи с панелью. */
export function useMetricTime() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const interval = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => window.clearInterval(interval);
  }, []);
  return now;
}
