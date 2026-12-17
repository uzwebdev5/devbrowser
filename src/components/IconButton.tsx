import type { ButtonHTMLAttributes, ReactNode } from 'react';

interface Props extends ButtonHTMLAttributes<HTMLButtonElement> {
  label: string;
  children: ReactNode;
}

export function IconButton({ label, children, className = '', ...rest }: Props) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      className={`no-drag flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-fg transition-colors hover:bg-hover focus-visible:outline-2 focus-visible:outline-primary disabled:cursor-default disabled:text-muted disabled:opacity-40 disabled:hover:bg-transparent ${className}`}
      {...rest}
    >
      {children}
    </button>
  );
}
