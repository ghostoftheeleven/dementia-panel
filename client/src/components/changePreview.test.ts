import { expect, it } from 'vitest';
import type { Server } from '../types';
import { changePreview } from './changePreview';

it('показывает только имена изменённых параметров и число клиентов, включая ноль', () => {
  const text = changePreview({ name: 'Узел', client_count: 0, h1: 'private-value' } as Server, ['H1'], 'Перезапуск');
  expect(text).toContain('Узел');
  expect(text).toContain('записей — 0');
  expect(text).toContain('H1');
  expect(text).not.toContain('private-value');
});
