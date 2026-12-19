'use client';

import clsx from 'clsx';
import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from 'react';

type ToastTone = 'good' | 'bad' | 'info';

interface ToastItem {
  id: string;
  tone: ToastTone;
  title: string;
  description?: string;
}

interface ToastApi {
  success: (title: string, description?: string) => void;
  error: (title: string, description?: string) => void;
  info: (title: string, description?: string) => void;
}

const ToastContext = createContext<ToastApi | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);

  const dismiss = useCallback((id: string) => {
    setItems((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const push = useCallback(
    (tone: ToastTone, title: string, description?: string) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      setItems((prev) => [...prev.slice(-3), { id, tone, title, description }]);
      setTimeout(() => dismiss(id), tone === 'bad' ? 6000 : 4200);
    },
    [dismiss],
  );

  const api = useMemo<ToastApi>(
    () => ({
      success: (title, description) => push('good', title, description),
      error: (title, description) => push('bad', title, description),
      info: (title, description) => push('info', title, description),
    }),
    [push],
  );

  return (
    <ToastContext.Provider value={api}>
      {children}
      <div
        aria-live="polite"
        className="fixed bottom-4 right-4 z-50 flex flex-col gap-2 w-full max-w-sm pointer-events-none px-4 sm:px-0"
      >
        {items.map((item) => (
          <div
            key={item.id}
            role="status"
            className={clsx(
              'pointer-events-auto rounded-lg border px-3.5 py-3 shadow-lg flex items-start gap-2.5 text-xs bg-[var(--s1)]',
              item.tone === 'good' && 'border-[var(--good)]',
              item.tone === 'bad' && 'border-[var(--bad)]',
              item.tone === 'info' && 'border-[var(--ln2)]',
            )}
          >
            {item.tone === 'good' ? (
              <CheckCircle2 className="h-4 w-4 text-[var(--good)] shrink-0 mt-0.5" />
            ) : item.tone === 'bad' ? (
              <AlertCircle className="h-4 w-4 text-[var(--bad)] shrink-0 mt-0.5" />
            ) : (
              <Info className="h-4 w-4 text-[var(--ac)] shrink-0 mt-0.5" />
            )}
            <div className="min-w-0 flex-1">
              <div className="font-medium text-[var(--tx)] leading-snug">{item.title}</div>
              {item.description ? (
                <div className="text-[var(--tx2)] mt-0.5 leading-snug">{item.description}</div>
              ) : null}
            </div>
            <button
              type="button"
              onClick={() => dismiss(item.id)}
              aria-label="Dismiss notification"
              className="text-[var(--tx3)] hover:text-[var(--tx)] cursor-pointer p-0.5"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastApi {
  const ctx = useContext(ToastContext);
  if (!ctx) {
    throw new Error('useToast must be used within ToastProvider');
  }
  return ctx;
}
