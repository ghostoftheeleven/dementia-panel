import { useId, type ComponentProps } from 'react';

const tones = {
  primary: 'bg-brand text-on-accent',
  secondary: 'border border-line bg-soft text-ink hover:bg-soft-2 hover:border-muted',
  quiet: 'text-muted hover:text-ink hover:bg-soft',
  danger: 'bg-bad-soft text-bad hover:bg-bad hover:text-on-accent',
};

type Action = ComponentProps<'button'> & { tone?: keyof typeof tones };

export function Button({ tone = 'secondary', type = 'button', className = '', ...props }: Action) {
  return <button type={type} className={`control btn-press rounded-lg focus-visible:outline-2 focus-visible:outline-brand ${tones[tone]} ${className}`} {...props} />;
}

export function IconButton(props: Action & { 'aria-label': string }) {
  return <Button tone="quiet" {...props} className={`control-icon ${props.className ?? ''}`} />;
}

export function Field({ label, id, className = '', ...props }: ComponentProps<'input'> & { label?: string }) {
  const auto = useId();
  const input = <input id={id ?? auto} className={`control-field ${className}`} {...props} />;
  if (!label) return input;
  return <div className="min-w-0">
    <label htmlFor={id ?? auto} className="block text-sm font-medium text-muted mb-1.5">{label}</label>
    {input}
  </div>;
}

const statuses = {
  neutral: 'bg-soft text-muted', info: 'bg-info-soft text-info', ok: 'bg-ok-soft text-ok',
  bad: 'bg-bad-soft text-bad', warn: 'bg-warn-soft text-warn',
};

export function StatusBadge({ tone = 'neutral', className = '', ...props }: ComponentProps<'span'> & { tone?: keyof typeof statuses }) {
  return <span className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-md text-xs font-medium ${statuses[tone]} ${className}`} {...props} />;
}

export function FilterBar({ className = '', ...props }: ComponentProps<'div'>) {
  return <div className={`flex flex-wrap items-center gap-2 min-w-0 ${className}`} {...props} />;
}
