import React, { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';

type ToastVariant = 'success' | 'error' | 'info';

interface ToastItem {
  id: string;
  variant: ToastVariant;
  title: string;
  description?: string;
}

interface ConfirmOptions {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
}

interface ToastContextValue {
  toast: {
    success: (title: string, description?: string) => void;
    error: (title: string, description?: string) => void;
    info: (title: string, description?: string) => void;
  };
  confirm: (options: ConfirmOptions) => Promise<boolean>;
}

const ToastContext = createContext<ToastContextValue | null>(null);

export const ToastProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [confirmState, setConfirmState] = useState<
    (ConfirmOptions & { resolve: (ok: boolean) => void }) | null
  >(null);
  const timersRef = useRef<Record<string, number>>({});

  const dismissToast = useCallback((id: string) => {
    if (timersRef.current[id]) {
      window.clearTimeout(timersRef.current[id]);
      delete timersRef.current[id];
    }
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const pushToast = useCallback(
    (variant: ToastVariant, title: string, description?: string) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      setToasts((prev) => [...prev.slice(-3), { id, variant, title, description }]);
      const duration = variant === 'error' ? 5200 : 3600;
      timersRef.current[id] = window.setTimeout(() => {
        dismissToast(id);
      }, duration);
    },
    [dismissToast]
  );

  const confirm = useCallback((options: ConfirmOptions) => {
    return new Promise<boolean>((resolve) => {
      setConfirmState({ ...options, resolve });
    });
  }, []);

  const closeConfirm = (result: boolean) => {
    if (!confirmState) return;
    const resolver = confirmState.resolve;
    setConfirmState(null);
    resolver(result);
  };

  const value = useMemo<ToastContextValue>(() => ({
    toast: {
      success: (title, description) => pushToast('success', title, description),
      error: (title, description) => pushToast('error', title, description),
      info: (title, description) => pushToast('info', title, description),
    },
    confirm,
  }), [pushToast, confirm]);

  return (
    <ToastContext.Provider value={value}>
      {children}

      {/* Floating Apple-style Top-Center Toast Popups */}
      <div
        className="pointer-events-none fixed top-4 right-4 left-4 z-[90] mx-auto flex max-w-md flex-col items-center gap-2 sm:top-5"
        aria-live="polite"
      >
        <AnimatePresence>
          {toasts.map((item) => {
            const isSuccess = item.variant === 'success';
            const isError = item.variant === 'error';
            const Icon = isSuccess ? CheckCircle2 : isError ? AlertCircle : Info;
            return (
              <motion.div
                key={item.id}
                layout
                initial={{ opacity: 0, y: -16, scale: 0.94 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: -12, scale: 0.94 }}
                transition={{ type: 'spring', stiffness: 420, damping: 28 }}
                className={`pointer-events-auto flex w-full items-start gap-3 rounded-2xl border px-4 py-3 shadow-[0_14px_38px_-10px_rgba(15,23,42,0.22)] backdrop-blur-xl ${
                  isError
                    ? 'border-red-200/90 bg-red-50/95 text-red-950'
                    : isSuccess
                      ? 'border-emerald-200/90 bg-emerald-50/95 text-emerald-950'
                      : 'border-[#7E03FC]/25 bg-white/95 text-slate-900'
                }`}
                role={isError ? 'alert' : 'status'}
              >
                <div
                  className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full ${
                    isError
                      ? 'bg-red-500 text-white'
                      : isSuccess
                        ? 'bg-emerald-500 text-white'
                        : 'bg-[#7E03FC] text-white'
                  }`}
                >
                  <Icon className="h-4 w-4" />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-bold leading-snug">{item.title}</p>
                  {item.description && (
                    <p className="mt-0.5 text-[11px] leading-snug opacity-80">
                      {item.description}
                    </p>
                  )}
                </div>
                <button
                  onClick={() => dismissToast(item.id)}
                  className="shrink-0 cursor-pointer rounded-full p-1 opacity-60 transition hover:bg-black/5 hover:opacity-100"
                  aria-label="Close notification"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </motion.div>
            );
          })}
        </AnimatePresence>
      </div>

      {/* Apple-style Confirmation Dialog */}
      <AnimatePresence>
        {confirmState && (
          <motion.div
            key="confirm-overlay"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/45 p-4 backdrop-blur-sm"
            onClick={() => closeConfirm(false)}
          >
            <motion.div
              key="confirm-card"
              initial={{ opacity: 0, scale: 0.93, y: 12 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.94, y: 8 }}
              transition={{ type: 'spring', stiffness: 420, damping: 30 }}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-sm overflow-hidden rounded-[26px] border border-white/70 bg-white/95 p-6 shadow-2xl backdrop-blur-2xl"
              role="dialog"
              aria-modal="true"
            >
              <h3 className="font-display text-base font-bold text-[#111111]">
                {confirmState.title}
              </h3>
              <p className="mt-1.5 text-xs leading-relaxed text-slate-600">
                {confirmState.message}
              </p>

              <div className="mt-5 flex items-center gap-2.5">
                <button
                  onClick={() => closeConfirm(false)}
                  className="flex-1 cursor-pointer rounded-2xl border border-slate-200 bg-slate-50 px-4 py-2.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-100 active:scale-[0.98]"
                >
                  {confirmState.cancelLabel || 'Cancel'}
                </button>
                <button
                  onClick={() => closeConfirm(true)}
                  className={`flex-1 cursor-pointer rounded-2xl px-4 py-2.5 text-xs font-semibold text-white transition active:scale-[0.98] ${
                    confirmState.destructive
                      ? 'bg-red-600 hover:bg-red-700'
                      : 'bg-[#7E03FC] hover:bg-[#6902D4]'
                  }`}
                >
                  {confirmState.confirmLabel || 'Confirm'}
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </ToastContext.Provider>
  );
};

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) {
    throw new Error('useToast must be used within ToastProvider');
  }
  return ctx;
}
