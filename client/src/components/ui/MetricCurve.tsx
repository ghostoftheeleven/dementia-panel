import { useId } from 'react';

type Point = { x: number; y: number };

/** Горизонтальные касательные удерживают кривую между соседними замерами. */
export function MetricCurve({ points, baseline, color }: { points: (Point | null)[]; baseline: number; color: string }) {
  const id = useId();
  const segments: Point[][] = [];
  let previous: Point | null = null;
  for (const point of points) {
    if (point) {
      if (!previous) segments.push([]);
      segments[segments.length - 1].push(point);
    }
    previous = point;
  }
  return <>
    <defs>
      <linearGradient id={id} x2="0" y2="100%">
        <stop stopColor={color} stopOpacity=".28" />
        <stop offset="1" stopColor={color} stopOpacity=".015" />
      </linearGradient>
    </defs>
    {segments.map(segment => {
      const first = segment[0];
      if (segment.length === 1) return <circle key={first.x} cx={first.x} cy={first.y} r="3" fill={color} />;
      const d = segment.reduce((path, { x, y }, i) => {
        if (!i) return `M${x} ${y}`;
        const prev = segment[i - 1];
        const mid = (x + prev.x) / 2;
        return `${path} C${mid} ${prev.y} ${mid} ${y} ${x} ${y}`;
      }, '');
      return <g key={first.x}>
        <path d={`${d} V${baseline} H${first.x} Z`} fill={`url(#${id})`} />
        <path d={d} stroke={color} strokeWidth="2" fill="none" vectorEffect="non-scaling-stroke" />
      </g>;
    })}
  </>;
}
