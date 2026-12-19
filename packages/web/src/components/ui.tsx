'use client';

import clsx from 'clsx';
import { X } from 'lucide-react';
import {
  useEffect,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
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
        'inline-flex items-center justify-center gap-1.5 rounded-md border font-medium transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ac)] focus-visible:ring-offset-1 focus-visible:ring-offset-[var(--bg)]',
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
        'inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium border tabular-nums whitespace-nowrap',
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
      {hint ? <span className="text-[11px] text-[var(--tx3)] leading-snug">{hint}</span> : null}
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

export function Switch({
  checked,
  onChange,
  label,
  description,
  disabled,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  description?: string;
  disabled?: boolean;
}) {
  return (
    <div className="flex items-start justify-between gap-4 py-1.5">
      <div className="min-w-0">
        <div className="text-xs font-medium text-[var(--tx)]">{label}</div>
        {description ? (
          <div className="text-[11px] text-[var(--tx3)] mt-0.5 leading-snug">{description}</div>
        ) : null}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={clsx(
          'relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors cursor-pointer disabled:opacity-45',
          checked
            ? 'border-[var(--ac)] bg-[var(--ac)]'
            : 'border-[var(--ln2)] bg-[var(--s3)]',
        )}
      >
        <span
          className={clsx(
            'inline-block h-3.5 w-3.5 rounded-full transition-transform',
            checked
              ? 'translate-x-4 bg-[var(--ac-fg)]'
              : 'translate-x-0.5 bg-[var(--tx2)]',
          )}
        />
      </button>
    </div>
  );
}

export function Tabs<T extends string>({
  tabs,
  value,
  onChange,
  className,
}: {
  tabs: { id: T; label: string; count?: number; icon?: ReactNode }[];
  value: T;
  onChange: (next: T) => void;
  className?: string;
}) {
  return (
    <div
      role="tablist"
      className={clsx(
        'inline-flex flex-wrap items-center gap-1 rounded-lg border border-[var(--ln)] bg-[var(--s1)] p-1',
        className,
      )}
    >
      {tabs.map((tab) => {
        const active = tab.id === value;
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(tab.id)}
            className={clsx(
              'inline-flex items-center gap-1.5 rounded-md px-3 h-8 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap',
              active
                ? 'bg-[var(--s2)] text-[var(--tx)] border border-[var(--ln2)]'
                : 'text-[var(--tx2)] hover:text-[var(--tx)] border border-transparent',
            )}
          >
            {tab.icon}
            <span>{tab.label}</span>
            {tab.count !== undefined ? (
              <span
                className={clsx(
                  'rounded px-1.5 py-0.25 text-[10px] tabular-nums',
                  active ? 'bg-[var(--s3)] text-[var(--tx)]' : 'bg-[var(--bg)] text-[var(--tx3)]',
                )}
              >
                {tab.count}
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}

export function Modal({
  open,
  onClose,
  title,
  subtitle,
  children,
  footer,
  maxWidth = 'max-w-lg',
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  children: ReactNode;
  footer?: ReactNode;
  maxWidth?: string;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className={clsx(
          'w-full rounded-lg border border-[var(--ln2)] bg-[var(--s1)] shadow-2xl overflow-hidden',
          maxWidth,
        )}
      >
        <div className="flex items-start justify-between gap-3 px-5 py-4 border-b border-[var(--ln)]">
          <div>
            <h2 className="text-sm font-semibold text-[var(--tx)]">{title}</h2>
            {subtitle ? <p className="text-xs text-[var(--tx2)] mt-0.5">{subtitle}</p> : null}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close dialog"
            className="text-[var(--tx3)] hover:text-[var(--tx)] cursor-pointer p-1 rounded"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="p-5 max-h-[72vh] overflow-y-auto">{children}</div>
        {footer ? (
          <div className="px-5 py-3.5 border-t border-[var(--ln)] bg-[var(--bg)] flex items-center justify-end gap-2">
            {footer}
          </div>
        ) : null}
      </div>
    </div>
  );
}

export function ConfirmDialog({
  open,
  onClose,
  onConfirm,
  title,
  description,
  confirmLabel = 'Confirm',
  danger = true,
  busy = false,
  children,
}: {
  open: boolean;
  onClose: () => void;
  onConfirm: () => void;
  title: string;
  description: string;
  confirmLabel?: string;
  danger?: boolean;
  busy?: boolean;
  children?: ReactNode;
}) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      subtitle={description}
      maxWidth="max-w-md"
      footer={
        <>
          <Button variant="ghost" size="sm" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button
            variant={danger ? 'danger' : 'primary'}
            size="sm"
            onClick={onConfirm}
            disabled={busy}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      {children ?? (
        <p className="text-xs text-[var(--tx2)]">
          This action takes effect immediately and is recorded in the immutable audit log.
        </p>
      )}
    </Modal>
  );
}

export function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon: ReactNode;
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center text-center py-12 px-6">
      <div className="h-10 w-10 rounded-lg border border-[var(--ln2)] bg-[var(--s2)] flex items-center justify-center text-[var(--ac)] mb-3">
        {icon}
      </div>
      <div className="text-sm font-semibold text-[var(--tx)]">{title}</div>
      <p className="text-xs text-[var(--tx2)] mt-1 max-w-sm leading-relaxed">{description}</p>
      {action ? <div className="mt-4">{action}</div> : null}
    </div>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={clsx('animate-pulse rounded-md bg-[var(--s3)]', className)} />;
}

export function ProgressBar({
  value,
  max,
  className,
}: {
  value: number;
  max: number;
  className?: string;
}) {
  const pct = max <= 0 ? (value > 0 ? 100 : 0) : Math.min(100, Math.round((value / max) * 100));
  const toneColor =
    pct >= 90 ? 'bg-[var(--bad)]' : pct >= 70 ? 'bg-[var(--warn)]' : 'bg-[var(--ac)]';
  return (
    <div
      className={clsx(
        'h-1.5 w-full rounded-full bg-[var(--s3)] overflow-hidden border border-[var(--ln)]',
        className,
      )}
    >
      <div className={clsx('h-full transition-all', toneColor)} style={{ width: `${pct}%` }} />
    </div>
  );
}
