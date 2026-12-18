'use client';

import clsx from 'clsx';
import type {
  ButtonHTMLAttributes,
  InputHTMLAttributes,
  ReactNode,
  SelectHTMLAttributes,
  TextareaHTMLAttributes,
} from 'react';

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'danger' | 'ghost';
  size?: 'sm' | 'md';
}

export function Button({
  variant = 'secondary',
  size = 'md',
  className,
  ...props
}: ButtonProps) {
  return (
    <button
      {...props}
      className={clsx(
        'inline-flex items-center justify-center gap-1.5 rounded-md border font-medium transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed',
        size === 'sm' ? 'h-8 px-2.5 text-xs' : 'h-9 px-3.5 text-sm',
        variant === 'primary' &&
          'border-[var(--ac)] bg-[var(--ac)] text-[var(--ac-fg)] hover:opacity-90',
        variant === 'secondary' &&
          'border-[var(--ln2)] bg-[var(--s2)] text-[var(--tx)] hover:bg-[var(--s3)]',
        variant === 'danger' &&
          'border-[var(--bad)] bg-[color-mix(in_srgb,var(--bad)_14%,transparent)] text-[var(--bad)] hover:bg-[color-mix(in_srgb,var(--bad)_22%,transparent)]',
        variant === 'ghost' &&
          'border-transparent bg-transparent text-[var(--tx2)] hover:bg-[var(--s3)] hover:text-[var(--tx)]',
        className,
      )}
    />
  );
}

export function Panel({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={clsx(
        'rounded-lg border border-[var(--ln)] bg-[var(--s1)]',
        className,
      )}
    >
      {children}
    </div>
  );
}

export function Badge({
  children,
  tone = 'neutral',
  className,
}: {
  children: ReactNode;
  tone?: 'neutral' | 'accent' | 'good' | 'warn' | 'bad';
  className?: string;
}) {
  return (
    <span
      className={clsx(
        'inline-flex items-center gap-1 rounded px-2 py-0.5 text-xs font-medium border tabular-nums',
        tone === 'neutral' && 'border-[var(--ln2)] bg-[var(--s2)] text-[var(--tx2)]',
        tone === 'accent' &&
          'border-[color-mix(in_srgb,var(--ac)_45%,transparent)] bg-[color-mix(in_srgb,var(--ac)_12%,transparent)] text-[var(--ac)]',
        tone === 'good' &&
          'border-[color-mix(in_srgb,var(--good)_45%,transparent)] bg-[color-mix(in_srgb,var(--good)_12%,transparent)] text-[var(--good)]',
        tone === 'warn' &&
          'border-[color-mix(in_srgb,var(--warn)_45%,transparent)] bg-[color-mix(in_srgb,var(--warn)_12%,transparent)] text-[var(--warn)]',
        tone === 'bad' &&
          'border-[color-mix(in_srgb,var(--bad)_50%,transparent)] bg-[color-mix(in_srgb,var(--bad)_14%,transparent)] text-[var(--bad)]',
        className,
      )}
    >
      {children}
    </span>
  );
}

export function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <label className="flex flex-col gap-1.5 text-xs">
      <span className="font-medium text-[var(--tx)]">{label}</span>
      {children}
      {hint ? <span className="text-[11px] text-[var(--tx3)]">{hint}</span> : null}
    </label>
  );
}

export function Input({ className, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      {...props}
      className={clsx(
        'h-9 w-full rounded-md border border-[var(--ln2)] bg-[var(--s2)] px-3 text-sm text-[var(--tx)] placeholder:text-[var(--tx3)] focus:border-[var(--ac)] focus:outline-none',
        className,
      )}
    />
  );
}

export function TextArea({ className, ...props }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return (
    <textarea
      {...props}
      className={clsx(
        'w-full rounded-md border border-[var(--ln2)] bg-[var(--s2)] p-3 text-sm text-[var(--tx)] placeholder:text-[var(--tx3)] focus:border-[var(--ac)] focus:outline-none',
        className,
      )}
    />
  );
}

export function Select({ className, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      {...props}
      className={clsx(
        'h-9 w-full rounded-md border border-[var(--ln2)] bg-[var(--s2)] px-2.5 text-sm text-[var(--tx)] focus:border-[var(--ac)] focus:outline-none',
        className,
      )}
    />
  );
}
