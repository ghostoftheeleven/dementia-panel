import { useEffect, useRef } from 'react';

/**
 * Глобальный Ctrl+K / ⌘K. Срабатывает и из полей ввода, но не перехватывает клавишу,
 * когда уже открыто модальное окно (в том числе сама палитра).
 */
export function useCommandPaletteShortcut(enabled: boolean, onOpen: () => void) {
  const onOpenRef = useRef(onOpen);
  useEffect(() => {
    onOpenRef.current = onOpen;
  });

  useEffect(() => {
    if (!enabled) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.repeat || event.altKey || event.shiftKey || !(event.ctrlKey || event.metaKey)) return;
      if (event.key.toLowerCase() !== 'k') return;
      if (document.querySelector('[role="dialog"]')) return;
      event.preventDefault();
      onOpenRef.current();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [enabled]);
}
