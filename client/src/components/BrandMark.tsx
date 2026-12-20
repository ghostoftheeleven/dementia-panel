import { rays } from '../assets/velafall.json';

export function BrandMark({ className = 'size-8' }: { className?: string }) {
  return (
    <svg className={`${className} shrink-0 fill-brand`} aria-hidden="true" viewBox="0 0 32 32">
      <path d={rays} fillRule="nonzero" />
    </svg>
  );
}
