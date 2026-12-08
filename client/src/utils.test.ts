import { describe, expect, it } from 'vitest';
import { parseServerDate } from './utils';

describe('parseServerDate', () => {
  it('нормализует SQLite datetime UTC в ISO-8601 с T и Z', () => {
    const date = parseServerDate('2026-12-09 03:04:05');
    expect(date.toISOString()).toBe('2026-12-09T03:04:05.000Z');
  });

  it('сохраняет доли секунды SQLite и не портит готовый ISO', () => {
    expect(parseServerDate('2026-12-09 03:04:05.123').toISOString()).toBe('2026-12-09T03:04:05.123Z');
    expect(parseServerDate('2026-12-09T03:04:05.123Z').toISOString()).toBe('2026-12-09T03:04:05.123Z');
  });
});
