import { render } from '@testing-library/react';
import { expect, it } from 'vitest';
import { MetricCurve } from './MetricCurve';

it('не соединяет замеры линией через пропуски и отображает одиночные точки', () => {
  const { container } = render(<svg>
    <MetricCurve points={[{ x: 1, y: 7 }, { x: 3, y: 2 }, null, { x: 9, y: 0 }]} baseline={10} color="currentColor" />
  </svg>);
  expect(container.querySelector('path[stroke]')).toHaveAttribute('d', 'M1 7 C2 7 2 2 3 2');
  expect(container.querySelector('circle')).toHaveAttribute('cx', '9');
});
