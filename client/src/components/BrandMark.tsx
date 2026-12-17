import React from 'react';

export const BrandMark: React.FC<{ className?: string }> = ({ className = 'w-8 h-8' }) => (
  <svg className={`${className} shrink-0`} aria-hidden="true" viewBox="-256 -256 512 512" fill="none" strokeWidth="26">
    <ellipse rx="212" ry="76" className="stroke-cyan" transform="rotate(-18)" />
    <ellipse rx="212" ry="76" className="stroke-brand" transform="rotate(-62)" />
    <circle r="38" className="fill-ink" />
  </svg>
);
