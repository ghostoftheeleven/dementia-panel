import { useEffect, useRef } from 'react';
import type { Overview } from '../types';

import { trafficRate, type TrafficSample } from '../overview';

const bell = (v: number, width: number) => Math.exp(-((v / width) ** 2));
function draw(ctx: CanvasRenderingContext2D, t: number, amplitude: number, mx: number, push: number) {
  ctx.clearRect(0, 0, 820, 185);
  for (let j = 0; j < 39; j++) {
    const z = j / 38, shift = 27 * Math.sin(t * .61 - z * 2), crest = 515 + j * 2 + shift;
    ctx.beginPath();
    for (let x = 0; x <= 820; x += 4) {
      const u = x - shift * .45;
      const height = 65 * bell(u - 270 + j * 3, 87) + (121 + 6 * Math.sin(t * .85)) * bell(x - crest, 107)
        + 63 * bell(u - 788 + j * 3, 97);
      const ripple = 9 * Math.sin(x / 34 + j / 7 - t) + 3 * Math.sin(x / 12 - j / 6 + t * 1.25)
        + 1.2 * Math.sin(x / 5 + j / 3 - t * .7);
      const y = 135 + j * 1.6 - height * (1 - j / 60) * amplitude + ripple
        + push * bell(x - mx, 88) * (.45 + .55 * Math.sin(z * 4));
      ctx.lineTo(x, Math.max(1, y));
    }
    ctx.globalAlpha = .88 - j * .017;
    ctx.stroke();
  }
}

export function StrataWave({ cpu, data }: { cpu: number | null; data?: Overview }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const sample = useRef<TrafficSample | undefined>(undefined);
  const target = useRef({ amplitude: .78, speed: .55 });
  useEffect(() => {
    target.current.amplitude = cpu === null ? .78 : .68 + .34 * Math.min(1, Math.max(0, cpu / 100));
  }, [cpu]);
  useEffect(() => {
    const current = data && { time: performance.now(), hour: data.hour, since: data.since, traffic: data.traffic };
    const rate = current && trafficRate(sample.current, current);
    sample.current = current;
    target.current.speed = rate == null ? .55 : .4 + Math.min(1.6, Math.log10(1 + rate / 1024) * .32);
  }, [data]);
  useEffect(() => {
    const el = canvas.current, parent = el?.parentElement;
    if (!el || !parent || typeof IntersectionObserver === 'undefined' || !window.matchMedia) return;
    const ctx = el.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(2, 0, 0, 2, 0, 0);
    ctx.strokeStyle = getComputedStyle(el).color;
    ctx.lineWidth = .85;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
    let frame = 0, last = 0, visible = false, phase = 0, mx = 520, x = 520, push = 0, pressure = 0;
    let { speed, amplitude } = target.current;
    const tick = (now: number) => {
      frame = requestAnimationFrame(tick);
      if (now - last < 30) return;
      speed += (target.current.speed - speed) * .04;
      amplitude += (target.current.amplitude - amplitude) * .04;
      phase += last ? Math.min(now - last, 80) * .00085 * speed : 0;
      last = now;
      mx += (x - mx) * .19;
      push += (pressure - push) * .15;
      draw(ctx, phase, amplitude, mx, push);
    };
    const sync = () => {
      cancelAnimationFrame(frame);
      last = 0;
      if (reduce.matches) draw(ctx, 0, target.current.amplitude, 0, 0);
      else if (visible && !document.hidden) frame = requestAnimationFrame(tick);
    };
    const move = (e: PointerEvent) => {
      const b = el.getBoundingClientRect();
      if (!b.width || !b.height) return;
      x = (e.clientX - b.left) * 820 / b.width;
      pressure = 36 * ((e.clientY - b.top) / b.height - .25);
    };
    const leave = () => { pressure = 0; };
    const observer = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; sync(); });
    observer.observe(parent);
    document.addEventListener('visibilitychange', sync);
    reduce.addEventListener('change', sync);
    parent.addEventListener('pointermove', move);
    parent.addEventListener('pointerleave', leave);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      document.removeEventListener('visibilitychange', sync);
      reduce.removeEventListener('change', sync);
      parent.removeEventListener('pointermove', move);
      parent.removeEventListener('pointerleave', leave);
    };
  }, []);
  return <canvas aria-hidden="true" ref={canvas} width="1640" height="370" className="strata-wave text-brand" />;
}
