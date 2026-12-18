import { afterEach, describe, expect, it } from 'vitest';
import { pinchView, readObjectStorage, type View } from './topologyMapHelpers';

afterEach(() => {
  window.localStorage.clear();
});

describe('сохранённые значения карты', () => {
  it('возвращает сохранённый объект', () => {
    window.localStorage.setItem('k', JSON.stringify({ bridges: false }));
    expect(readObjectStorage('k', { bridges: true })).toEqual({ bridges: false });
  });

  it('не отдаёт null, строку или массив вместо объекта', () => {
    for (const bad of ['null', '"text"', '[1,2]', '42']) {
      window.localStorage.setItem('k', bad);
      expect(readObjectStorage('k', { bridges: true }), bad).toEqual({ bridges: true });
    }
  });

  it('повреждённый JSON не роняет чтение', () => {
    window.localStorage.setItem('k', '{oops');
    expect(readObjectStorage('k', { countries: true })).toEqual({ countries: true });
  });
});

describe('масштаб щипком', () => {
  const bounds: View = { x: 0, y: 0, w: 1000, h: 600 };
  const rect = { left: 0, top: 0, width: 1000, height: 600 };
  const mid = { x: 500, y: 300 };

  it('ограничен теми же пределами, что и колесо', () => {
    const start: View = { x: 0, y: 0, w: 1000, h: 600 };
    // Сильное сжатие пальцами не уменьшает карту ниже 12% базового размера
    const zoomedOut = pinchView(start, 10, 1000, mid, rect, 1000 / 600, bounds);
    expect(zoomedOut.w).toBeCloseTo(1000 * 0.12);
    // Сильное растяжение не увеличивает выше 300%
    const zoomedIn = pinchView(start, 1000, 10, mid, rect, 1000 / 600, bounds);
    expect(zoomedIn.w).toBeCloseTo(1000 * 3);
  });
});
