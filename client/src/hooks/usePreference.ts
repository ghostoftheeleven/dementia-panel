import { useEffect, useState } from 'react';

/** Родитель монтируется с key учётной записи. В хранилище попадают только настройки интерфейса. */
export function usePreference<T>(key: string, fallback: T, valid: (value: T) => boolean) {
  const [value, setValue] = useState<T>(() => {
    try {
      const stored = JSON.parse(localStorage.getItem(key) ?? 'null');
      if (stored !== null && valid(stored)) return stored;
    } catch { /* Локальное хранилище недоступно или повреждено. */ }
    return fallback;
  });
  useEffect(() => {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* До закрытия страницы. */ }
  }, [key, value]);
  return [value, setValue] as const;
}

export function useFavorites(owner: string) {
  return usePreference<number[]>(`dementia.favorites.${owner}`, [], ids => Array.isArray(ids) && ids.every(Number.isSafeInteger));
}
