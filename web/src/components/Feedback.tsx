import React, { createContext, useContext, useState, useCallback, useEffect } from 'react';
import {
  CheckCircle2,
  XCircle,
  AlertTriangle,
  Info,
  Trash2,
  ShieldAlert,
  X,
} from 'lucide-react';

type ToastKind = 'success' | 'error' | 'warning' | 'info';

interface ToastItem {
  id: number;
  kind: ToastKind;
  title: string;
  detail?: string;
}

export interface ConfirmOptions {
  title: string;
  message: string;
  target?: string;
  confirmText?: string;
  cancelText?: string;
  variant?: 'danger' | 'warning' | 'primary';
}

interface ConfirmState extends ConfirmOptions {
  resolve: (ok: boolean) => void;
}

interface FeedbackContextValue {
  toast: {
    success: (title: string, detail?: string) => void;
    error: (title: string, detail?: string) => void;
    warning: (title: string, detail?: string) => void;
    info: (title: string, detail?: string) => void;
  };
  confirmDialog: (opts: ConfirmOptions) => Promise<boolean>;
}

const FeedbackContext = createContext<FeedbackContextValue | null>(null);

export function useFeedback(): FeedbackContextValue {
  const ctx = useContext(FeedbackContext);
  if (!ctx) {
    throw new Error('useFeedback must be used inside FeedbackProvider');
  }
  return ctx;
}

let nextToastId = 1;

export const FeedbackProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [confirmState, setConfirmState] = useState<ConfirmState | null>(null);

  const removeToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const pushToast = useCallback(
    (kind: ToastKind, title: string, detail?: string) => {
      const id = nextToastId++;
      setToasts((prev) => [...prev.slice(-4), { id, kind, title, detail }]);
      const ttl = kind === 'error' ? 6000 : 3800;
      window.setTimeout(() => removeToast(id), ttl);
    },
    [removeToast]
  );

  const confirmDialog = useCallback((opts: ConfirmOptions): Promise<boolean> => {
    return new Promise<boolean>((resolve) => {
      setConfirmState({ ...opts, resolve });
    });
  }, []);

  const closeConfirm = useCallback(
    (result: boolean) => {
      if (confirmState) {
        confirmState.resolve(result);
        setConfirmState(null);
      }
    },
    [confirmState]
  );

  useEffect(() => {
    if (!confirmState) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeConfirm(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [confirmState, closeConfirm]);

  const value: FeedbackContextValue = {
    toast: {
      success: (title, detail) => pushToast('success', title, detail),
      error: (title, detail) => pushToast('error', title, detail),
      warning: (title, detail) => pushToast('warning', title, detail),
      info: (title, detail) => pushToast('info', title, detail),
    },
    confirmDialog,
  };

  return (
    <FeedbackContext.Provider value={value}>
      {children}

      {/* Stacked Non-blocking Toast Notifications */}
      <div className="fixed top-4 right-4 z-[95] flex flex-col gap-2.5 w-full max-w-sm pointer-events-none px-4 sm:px-0">
        {toasts.map((t) => {
          const styles = {
            success: {
              border: 'border-emerald-500/40 bg-slate-900/95',
              icon: <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />,
              title: 'text-emerald-200',
            },
            error: {
              border: 'border-rose-500/45 bg-slate-900/95',
              icon: <XCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />,
              title: 'text-rose-200',
            },
            warning: {
              border: 'border-amber-500/45 bg-slate-900/95',
              icon: <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />,
              title: 'text-amber-200',
            },
            info: {
              border: 'border-cyan-500/40 bg-slate-900/95',
              icon: <Info className="w-4 h-4 text-cyan-400 shrink-0 mt-0.5" />,
              title: 'text-cyan-200',
            },
          }[t.kind];

          return (
            <div
              key={t.id}
              className={`pointer-events-auto backdrop-blur-md border rounded-2xl px-4 py-3 shadow-2xl shadow-black/60 flex items-start justify-between gap-3 transition-all ${styles.border}`}
            >
              <div className="flex items-start gap-2.5 min-w-0">
                {styles.icon}
                <div className="min-w-0">
                  <div className={`text-xs font-bold leading-snug ${styles.title}`}>{t.title}</div>
                  {t.detail && (
                    <div className="text-[11px] text-slate-300 mt-0.5 break-words whitespace-pre-wrap leading-relaxed max-h-48 overflow-y-auto pr-1">
                      {t.detail}
                    </div>
                  )}
                </div>
              </div>
              <button
                onClick={() => removeToast(t.id)}
                className="p-1 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-white cursor-pointer shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          );
        })}
      </div>

      {/* Custom Glassmorphic Confirmation Modal */}
      {confirmState && (
        <div
          onClick={() => closeConfirm(false)}
          className="fixed inset-0 z-[100] bg-slate-950/75 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-slate-900 border border-slate-700/90 rounded-2xl w-full max-w-md p-5 shadow-2xl shadow-black/70 space-y-4"
          >
            <div className="flex items-start gap-3.5">
              <div
                className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 border ${
                  confirmState.variant === 'danger'
                    ? 'bg-rose-500/15 border-rose-500/35 text-rose-400'
                    : confirmState.variant === 'warning'
                    ? 'bg-amber-500/15 border-amber-500/35 text-amber-400'
                    : 'bg-cyan-500/15 border-cyan-500/35 text-cyan-400'
                }`}
              >
                {confirmState.variant === 'danger' ? (
                  <Trash2 className="w-5 h-5" />
                ) : confirmState.variant === 'warning' ? (
                  <AlertTriangle className="w-5 h-5" />
                ) : (
                  <ShieldAlert className="w-5 h-5" />
                )}
              </div>

              <div className="min-w-0 flex-1">
                <h3 className="text-sm font-bold text-white">{confirmState.title}</h3>
                {confirmState.target && (
                  <div className="inline-block mt-1.5 px-2.5 py-0.5 rounded-lg bg-slate-950 border border-slate-800 text-xs font-mono text-cyan-300 max-w-full truncate">
                    {confirmState.target}
                  </div>
                )}
                <p className="text-xs text-slate-300 mt-2 leading-relaxed">{confirmState.message}</p>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-slate-800/80">
              <button
                type="button"
                onClick={() => closeConfirm(false)}
                className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-medium text-slate-200 cursor-pointer transition"
              >
                {confirmState.cancelText || 'Hủy bỏ'}
              </button>
              <button
                type="button"
                autoFocus
                onClick={() => closeConfirm(true)}
                className={`px-4 py-2 rounded-xl text-xs font-bold cursor-pointer transition ${
                  confirmState.variant === 'danger'
                    ? 'bg-rose-500 hover:bg-rose-400 text-white shadow-lg shadow-rose-500/20'
                    : confirmState.variant === 'warning'
                    ? 'bg-amber-500 hover:bg-amber-400 text-slate-950 shadow-lg shadow-amber-500/20'
                    : 'bg-cyan-500 hover:bg-cyan-400 text-slate-950 shadow-lg shadow-cyan-500/20'
                }`}
              >
                {confirmState.confirmText || 'Xác nhận'}
              </button>
            </div>
          </div>
        </div>
      )}
    </FeedbackContext.Provider>
  );
};
