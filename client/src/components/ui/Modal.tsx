import React, { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';

/**
 * Каркас всех модальных окон: затемнение, role="dialog", Esc, возврат фокуса и ловушка Tab.
 * Внутри — обычная панель окна с прежней разметкой. Окно, открытое поверх другого (подтверждение), закрывается первым:
 * Esc и Tab обрабатывает только верхнее.
 */
const stack: symbol[] = [];
let savedBodyOverflow: string | null = null;

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

interface ModalShellProps {
  /** Короткое название окна для скринридеров */
  label: string;
  onClose: () => void;
  /** Подтверждения поверх обычных окон */
  elevated?: boolean;
  /**
   * `drawer` — боковая панель слева на всю высоту (меню разделов на телефоне). Только у неё тап по затемнению закрывает окно:
   * в меню нечего потерять, а у обычных окон с формами закрытие по фону не принято (AGENTS.md).
   */
  variant?: 'center' | 'drawer';
  /**
   * Закрывать ли окно по Esc (по умолчанию — да). Выключайте, пока идёт необратимый процесс,
   * который нельзя прервать закрытием окна (обновление панели), — тогда и кнопку закрытия прячьте/блокируйте.
   */
  closeOnEsc?: boolean;
  children: React.ReactNode;
}

export const ModalShell: React.FC<ModalShellProps> = ({ label, onClose, elevated = false, variant = 'center', closeOnEsc = true, children }) => {
  const ref = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  const closeOnEscRef = useRef(closeOnEsc);
  useEffect(() => {
    onCloseRef.current = onClose;
    closeOnEscRef.current = closeOnEsc;
  });

  useEffect(() => {
    const id = Symbol('modal');
    if (stack.length === 0) {
      savedBodyOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
    }
    stack.push(id);
    const previous = document.activeElement as HTMLElement | null;
    const root = ref.current;

    // Фокус — на первое поле/кнопку окна; если там нет ничего, на сам диалог
    if (root && !root.contains(document.activeElement)) {
      const first = root.querySelector<HTMLElement>('[data-autofocus]') ?? root.querySelector<HTMLElement>(FOCUSABLE);
      (first ?? root).focus();
    }

    const onKey = (e: KeyboardEvent) => {
      if (stack[stack.length - 1] !== id) return;
      if (e.key === 'Escape') {
        e.stopPropagation();
        if (closeOnEscRef.current) onCloseRef.current();
        return;
      }
      if (e.key !== 'Tab' || !root) return;
      const items = [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => {
        const style = getComputedStyle(el);
        return style.display !== 'none' && style.visibility !== 'hidden';
      });
      if (items.length === 0) {
        e.preventDefault();
        root.focus();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      if (e.shiftKey && (active === first || active === root)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      } else if (!root.contains(active)) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKey, true);

    return () => {
      document.removeEventListener('keydown', onKey, true);
      const index = stack.indexOf(id);
      if (index >= 0) stack.splice(index, 1);
      if (stack.length === 0) {
        document.body.style.overflow = savedBodyOverflow ?? '';
        savedBodyOverflow = null;
      }
      previous?.focus?.();
    };
  }, []);

  // Через портал в body: предок с backdrop-filter/transform (например, шапка) превращает position: fixed в «относительно предка»
  return createPortal(
    <div
      ref={ref}
      role="dialog"
      aria-modal="true"
      aria-label={label}
      tabIndex={-1}
      className={`fixed inset-0 ${elevated ? 'z-[60]' : 'z-50'} flex ${variant === 'drawer' ? 'items-stretch justify-start' : 'items-center justify-center p-4'} bg-page/80 backdrop-blur-sm animate-in fade-in duration-200 outline-none`}
    >
      {children}
      {variant === 'drawer' && (
        <button type="button" data-guest-ok aria-label="Закрыть боковое меню" className="flex-1" onClick={() => onCloseRef.current()} />
      )}
    </div>,
    document.body
  );
};
