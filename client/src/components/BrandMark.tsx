import React from 'react';

/** Логотип панели: минималистичный знак (оформление Obsidian Linear) */
export const BrandMark: React.FC<{ className?: string }> = ({ className = 'w-8 h-8' }) => (
  <span
    className={`${className} shrink-0 rounded-lg bg-brand text-on-accent relative inline-flex items-center justify-center`}
    aria-hidden="true"
  >
    <span className="w-[46%] h-[46%] rounded-full border-[2.5px] border-current" />
  </span>
);
