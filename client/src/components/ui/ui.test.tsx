import React, { useState } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { ModalShell } from './Modal';
import { FeedbackProvider } from './Feedback';
import { useFeedback } from './feedback-context';

const Host: React.FC<{ onClose?: () => void }> = ({ onClose = () => {} }) => {
  const [open, setOpen] = useState(true);
  return (
    <div>
      <button>снаружи</button>
      {open && (
        <ModalShell label="Тест" onClose={() => { onClose(); setOpen(false); }}>
          <div>
            <input aria-label="поле" />
            <button>действие</button>
          </div>
        </ModalShell>
      )}
    </div>
  );
};

describe('ModalShell', () => {
  it('выводится в body, а не внутри предка с backdrop-filter (иначе fixed считается от предка)', () => {
    render(
      <header style={{ backdropFilter: 'blur(4px)' }} data-testid="blurred">
        <ModalShell label="Из шапки" onClose={() => {}}>
          <button>ок</button>
        </ModalShell>
      </header>
    );
    const dialog = screen.getByRole('dialog', { name: 'Из шапки' });
    expect(dialog.parentElement).toBe(document.body);
    expect(screen.getByTestId('blurred').contains(dialog)).toBe(false);
  });

  it('объявляет диалог и переводит фокус внутрь', () => {
    render(<Host />);
    const dialog = screen.getByRole('dialog', { name: 'Тест' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog.contains(document.activeElement)).toBe(true);
  });

  it('закрывается по Esc и возвращает фокус туда, где он был', () => {
    const onClose = vi.fn();
    const { rerender } = render(<div><button>до окна</button></div>);
    const before = screen.getByText('до окна');
    before.focus();
    rerender(<div><button>до окна</button><Host onClose={onClose} /></div>);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(before);
  });

  it('держит Tab внутри окна', () => {
    render(<Host />);
    const button = screen.getByText('действие');
    button.focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(document.activeElement).toBe(screen.getByLabelText('поле'));
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(button);
  });

  it('блокирует прокрутку страницы, пока окно открыто', () => {
    const { unmount } = render(<Host />);
    expect(document.body.style.overflow).toBe('hidden');
    unmount();
    expect(document.body.style.overflow).not.toBe('hidden');
  });

  it('при закрытии нижнего окна раньше верхнего восстанавливает исходный overflow', () => {
    document.body.style.overflow = 'auto';
    const { rerender } = render(
      <>
        <ModalShell key="lower" label="нижнее" onClose={() => {}}>
          <button>a</button>
        </ModalShell>
        <ModalShell key="upper" label="верхнее" onClose={() => {}} elevated>
          <button>b</button>
        </ModalShell>
      </>
    );
    expect(document.body.style.overflow).toBe('hidden');

    rerender(
      <>
        <ModalShell key="upper" label="верхнее" onClose={() => {}} elevated>
          <button>b</button>
        </ModalShell>
      </>
    );
    expect(document.body.style.overflow).toBe('hidden');

    rerender(<></>);
    expect(document.body.style.overflow).toBe('auto');
    document.body.style.overflow = '';
  });

  it('closeOnEsc={false} не даёт Esc закрыть окно, а после снятия запрета — закрывает', () => {
    const onClose = vi.fn();
    const { rerender } = render(
      <ModalShell label="обновление" onClose={onClose} closeOnEsc={false}>
        <button>внутри</button>
      </ModalShell>
    );
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: 'обновление' })).toBeInTheDocument();

    rerender(
      <ModalShell label="обновление" onClose={onClose} closeOnEsc>
        <button>внутри</button>
      </ModalShell>
    );
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('Esc закрывает только верхнее из окон (открытое позже)', () => {
    const outer = vi.fn();
    const inner = vi.fn();
    const { rerender } = render(
      <ModalShell label="нижнее" onClose={outer}>
        <button>a</button>
      </ModalShell>
    );
    rerender(
      <>
        <ModalShell label="нижнее" onClose={outer}>
          <button>a</button>
        </ModalShell>
        <ModalShell label="верхнее" onClose={inner} elevated>
          <button>b</button>
        </ModalShell>
      </>
    );
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(inner).toHaveBeenCalledTimes(1);
    expect(outer).not.toHaveBeenCalled();
  });
});

const Probe: React.FC<{ onResult: (v: unknown) => void }> = ({ onResult }) => {
  const { toast, confirm, alert } = useFeedback();
  return (
    <>
      <button onClick={() => toast('Готово', 'success')}>тост</button>
      <button onClick={() => toast('Сломалось', 'error')}>ошибка</button>
      <button onClick={async () => onResult(await confirm({ message: 'Удалить?', danger: true, confirmLabel: 'Удалить' }))}>вопрос</button>
      <button onClick={async () => onResult(await alert('Длинный текст', 'Итог'))}>сообщение</button>
    </>
  );
};

const ParallelProbe: React.FC<{ onResult: (v: unknown) => void }> = ({ onResult }) => {
  const { confirm } = useFeedback();
  return (
    <button
      onClick={() => {
        void confirm({ message: 'Первый вопрос', title: 'Первый' }).then((v) => onResult(['first', v]));
        void confirm({ message: 'Второй вопрос', title: 'Второй' }).then((v) => onResult(['second', v]));
      }}
    >
      два вопроса
    </button>
  );
};

describe('Feedback', () => {
  it('показывает тост (ошибка — role=alert) и закрывает его вручную', () => {
    render(<FeedbackProvider><Probe onResult={() => {}} /></FeedbackProvider>);
    fireEvent.click(screen.getByText('тост'));
    expect(screen.getByRole('status')).toHaveTextContent('Готово');
    fireEvent.click(screen.getByText('ошибка'));
    expect(screen.getByRole('alert')).toHaveTextContent('Сломалось');
    fireEvent.click(screen.getAllByLabelText('Закрыть уведомление')[0]);
    expect(screen.queryByText('Готово')).toBeNull();
  });

  it('confirm возвращает true по кнопке и false по Esc или отмене', async () => {
    const results: unknown[] = [];
    render(<FeedbackProvider><Probe onResult={(v) => results.push(v)} /></FeedbackProvider>);

    fireEvent.click(screen.getByText('вопрос'));
    expect(screen.getByRole('dialog', { name: 'Подтвердите действие' })).toHaveTextContent('Удалить?');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Удалить' })); });

    fireEvent.click(screen.getByText('вопрос'));
    await act(async () => { fireEvent.keyDown(document, { key: 'Escape' }); });

    fireEvent.click(screen.getByText('вопрос'));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Отмена' })); });

    expect(results).toEqual([true, false, false]);
  });

  it('параллельные confirm ставятся в очередь и оба промиса завершаются', async () => {
    const results: unknown[] = [];
    render(<FeedbackProvider><ParallelProbe onResult={(v) => results.push(v)} /></FeedbackProvider>);

    fireEvent.click(screen.getByText('два вопроса'));
    expect(screen.getByRole('dialog', { name: 'Первый' })).toHaveTextContent('Первый вопрос');
    expect(screen.queryByRole('dialog', { name: 'Второй' })).toBeNull();

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Подтвердить' })); });
    expect(results).toEqual([['first', true]]);
    expect(screen.getByRole('dialog', { name: 'Второй' })).toHaveTextContent('Второй вопрос');

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Отмена' })); });
    expect(results).toEqual([['first', true], ['second', false]]);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('auth_unauthorized закрывает активный confirm и очищает очередь', async () => {
    const results: unknown[] = [];
    render(<FeedbackProvider><ParallelProbe onResult={(v) => results.push(v)} /></FeedbackProvider>);

    fireEvent.click(screen.getByText('два вопроса'));
    expect(screen.getByRole('dialog', { name: 'Первый' })).toBeInTheDocument();

    await act(async () => {
      window.dispatchEvent(new Event('auth_unauthorized'));
    });

    expect(results).toEqual([['first', false], ['second', false]]);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('alert ждёт нажатия «Понятно»', async () => {
    const results: unknown[] = [];
    render(<FeedbackProvider><Probe onResult={(v) => results.push(v)} /></FeedbackProvider>);
    fireEvent.click(screen.getByText('сообщение'));
    expect(screen.getByRole('dialog', { name: 'Итог' })).toHaveTextContent('Длинный текст');
    expect(screen.queryByRole('button', { name: 'Отмена' })).toBeNull();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Понятно' })); });
    expect(results).toEqual([undefined]);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
