"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Info,
  ShieldAlert,
  X,
} from "lucide-react";

export type FeedbackTone = "error" | "success" | "info";
export type DialogTone = "danger" | "warning" | "emerald" | "indigo";

export interface NotifyOptions {
  message: string;
  title?: string;
  tone?: FeedbackTone;
  durationMs?: number;
}

export interface ConfirmDialogOptions {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: DialogTone;
}

export interface PromptDialogOptions {
  title: string;
  message: string;
  label?: string;
  defaultValue?: string;
  placeholder?: string;
  minLength?: number;
  maxLength?: number;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: DialogTone;
  multiline?: boolean;
}

interface ToastItem {
  id: string;
  message: string;
  title?: string;
  tone: FeedbackTone;
}

type PendingDialog =
  | {
      kind: "confirm";
      options: ConfirmDialogOptions;
      resolve: (value: boolean) => void;
    }
  | {
      kind: "prompt";
      options: PromptDialogOptions;
      resolve: (value: string | null) => void;
    };

interface UiFeedbackContextValue {
  notify: (options: NotifyOptions | string) => void;
  confirmDialog: (options: ConfirmDialogOptions) => Promise<boolean>;
  promptDialog: (options: PromptDialogOptions) => Promise<string | null>;
}

const UiFeedbackContext = createContext<UiFeedbackContextValue | null>(null);

function getDialogToneClasses(tone: DialogTone = "danger") {
  switch (tone) {
    case "emerald":
      return {
        iconWrap: "bg-emerald-500/15 border-emerald-500/30 text-emerald-400",
        confirmBtn: "bg-emerald-600 hover:bg-emerald-500 text-white",
      };
    case "warning":
      return {
        iconWrap: "bg-amber-500/15 border-amber-500/30 text-amber-400",
        confirmBtn: "bg-amber-600 hover:bg-amber-500 text-white",
      };
    case "indigo":
      return {
        iconWrap: "bg-indigo-500/15 border-indigo-500/30 text-indigo-400",
        confirmBtn: "bg-indigo-600 hover:bg-indigo-500 text-white",
      };
    case "danger":
    default:
      return {
        iconWrap: "bg-rose-500/15 border-rose-500/30 text-rose-400",
        confirmBtn: "bg-rose-600 hover:bg-rose-500 text-white",
      };
  }
}

function getToastClasses(tone: FeedbackTone) {
  switch (tone) {
    case "success":
      return "bg-slate-900/95 border-emerald-500/40 text-emerald-200";
    case "info":
      return "bg-slate-900/95 border-sky-500/40 text-sky-200";
    case "error":
    default:
      return "bg-slate-900/95 border-red-500/40 text-red-200";
  }
}

/**
 * Proveedor global de retroalimentación visual (notificaciones toast y modales
 * accesibles de confirmación/entrada) que reemplaza por completo a
 * alert(), confirm() y prompt() nativos del navegador.
 */
export function UiFeedbackProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [pendingDialog, setPendingDialog] = useState<PendingDialog | null>(null);
  const [promptValue, setPromptValue] = useState("");
  const [promptError, setPromptError] = useState<string | null>(null);

  const pendingRef = useRef<PendingDialog | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const cancelBtnRef = useRef<HTMLButtonElement | null>(null);
  const promptFieldRef = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);

  pendingRef.current = pendingDialog;

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const notify = useCallback(
    (input: NotifyOptions | string) => {
      const opts: NotifyOptions = typeof input === "string" ? { message: input } : input;
      const cleanMessage = String(opts.message || "").trim();
      if (!cleanMessage) return;

      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const tone: FeedbackTone = opts.tone || "error";
      const durationMs = opts.durationMs ?? 5500;

      setToasts((prev) => [...prev.slice(-3), { id, message: cleanMessage, title: opts.title, tone }]);

      window.setTimeout(() => {
        dismissToast(id);
      }, durationMs);
    },
    [dismissToast]
  );

  const closeCurrentDialogCancelled = useCallback(() => {
    const active = pendingRef.current;
    if (!active) return;

    if (active.kind === "confirm") {
      active.resolve(false);
    } else {
      active.resolve(null);
    }
    setPendingDialog(null);
    setPromptError(null);
  }, []);

  const confirmDialog = useCallback((options: ConfirmDialogOptions): Promise<boolean> => {
    if (pendingRef.current) {
      if (pendingRef.current.kind === "confirm") {
        pendingRef.current.resolve(false);
      } else {
        pendingRef.current.resolve(null);
      }
    }

    previousFocusRef.current = document.activeElement as HTMLElement | null;

    return new Promise<boolean>((resolve) => {
      setPromptError(null);
      setPendingDialog({ kind: "confirm", options, resolve });
    });
  }, []);

  const promptDialog = useCallback((options: PromptDialogOptions): Promise<string | null> => {
    if (pendingRef.current) {
      if (pendingRef.current.kind === "confirm") {
        pendingRef.current.resolve(false);
      } else {
        pendingRef.current.resolve(null);
      }
    }

    previousFocusRef.current = document.activeElement as HTMLElement | null;

    return new Promise<string | null>((resolve) => {
      setPromptValue(options.defaultValue ?? "");
      setPromptError(null);
      setPendingDialog({ kind: "prompt", options, resolve });
    });
  }, []);

  useEffect(() => {
    if (!pendingDialog) {
      if (previousFocusRef.current && document.contains(previousFocusRef.current)) {
        const elToFocus = previousFocusRef.current;
        previousFocusRef.current = null;
        window.requestAnimationFrame(() => elToFocus.focus());
      }
      return;
    }

    const rafId = window.requestAnimationFrame(() => {
      if (pendingDialog.kind === "prompt" && promptFieldRef.current) {
        promptFieldRef.current.focus();
      } else {
        cancelBtnRef.current?.focus();
      }
    });

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        closeCurrentDialogCancelled();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [pendingDialog, closeCurrentDialogCancelled]);

  const handleConfirmAccept = () => {
    if (!pendingDialog || pendingDialog.kind !== "confirm") return;
    pendingDialog.resolve(true);
    setPendingDialog(null);
  };

  const handlePromptSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!pendingDialog || pendingDialog.kind !== "prompt") return;

    const minLength = pendingDialog.options.minLength ?? 1;
    const trimmed = promptValue.trim();
    if (minLength > 0 && trimmed.length < minLength) {
      setPromptError(
        minLength === 1
          ? "Este campo es obligatorio."
          : `Ingresa al menos ${minLength} caracteres.`
      );
      return;
    }

    pendingDialog.resolve(trimmed);
    setPendingDialog(null);
    setPromptError(null);
  };

  const dialogTone = pendingDialog?.options.tone ?? "danger";
  const toneClasses = getDialogToneClasses(dialogTone);

  return (
    <UiFeedbackContext.Provider value={{ notify, confirmDialog, promptDialog }}>
      {children}

      {/* Pila de notificaciones Toast accesibles */}
      {toasts.length > 0 && (
        <div
          aria-live="polite"
          className="fixed top-20 right-3 sm:right-5 left-3 sm:left-auto z-[95] flex flex-col gap-2.5 sm:w-full sm:max-w-sm pointer-events-none"
        >
          {toasts.map((toast) => (
            <div
              key={toast.id}
              role={toast.tone === "error" ? "alert" : "status"}
              className={`pointer-events-auto flex items-start gap-2.5 p-3.5 rounded-2xl border shadow-2xl backdrop-blur-md text-xs ${getToastClasses(toast.tone)}`}
            >
              {toast.tone === "success" ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" aria-hidden="true" />
              ) : toast.tone === "info" ? (
                <Info className="w-4 h-4 text-sky-400 shrink-0 mt-0.5" aria-hidden="true" />
              ) : (
                <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" aria-hidden="true" />
              )}
              <div className="flex-1 min-w-0 leading-relaxed">
                {toast.title && (
                  <p className="font-bold text-white mb-0.5 break-words">{toast.title}</p>
                )}
                <p className="break-words">{toast.message}</p>
              </div>
              <button
                type="button"
                onClick={() => dismissToast(toast.id)}
                aria-label="Cerrar notificación"
                className="p-1 text-slate-400 hover:text-white rounded-lg hover:bg-slate-800/80 transition shrink-0 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Modal accesible compartido de Confirmación / Prompt */}
      {pendingDialog && (
        <div
          className="fixed inset-0 z-[90] flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm overflow-y-auto"
          onClick={closeCurrentDialogCancelled}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="ui-feedback-dialog-title"
            aria-describedby="ui-feedback-dialog-message"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md max-h-[90vh] overflow-y-auto bg-slate-900 border border-slate-700 rounded-3xl p-5 sm:p-6 shadow-2xl space-y-4 animate-in fade-in zoom-in-95"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-3 min-w-0">
                <div
                  className={`w-10 h-10 rounded-2xl border flex items-center justify-center shrink-0 ${toneClasses.iconWrap}`}
                >
                  {dialogTone === "emerald" ? (
                    <ShieldAlert className="w-5 h-5" aria-hidden="true" />
                  ) : (
                    <AlertTriangle className="w-5 h-5" aria-hidden="true" />
                  )}
                </div>
                <div className="min-w-0">
                  <h3
                    id="ui-feedback-dialog-title"
                    className="text-base sm:text-lg font-bold text-white leading-snug break-words"
                  >
                    {pendingDialog.options.title}
                  </h3>
                  <p
                    id="ui-feedback-dialog-message"
                    className="text-xs sm:text-sm text-slate-300 mt-1.5 leading-relaxed break-words"
                  >
                    {pendingDialog.options.message}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={closeCurrentDialogCancelled}
                aria-label="Cerrar diálogo"
                className="p-1.5 text-slate-400 hover:text-white rounded-xl hover:bg-slate-800 transition shrink-0 cursor-pointer"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>

            {pendingDialog.kind === "confirm" ? (
              <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-2">
                <button
                  ref={cancelBtnRef}
                  type="button"
                  onClick={closeCurrentDialogCancelled}
                  className="w-full sm:w-auto px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold transition cursor-pointer"
                >
                  {pendingDialog.options.cancelLabel || "Cancelar"}
                </button>
                <button
                  type="button"
                  onClick={handleConfirmAccept}
                  className={`w-full sm:w-auto px-4 py-2.5 rounded-xl text-xs font-bold transition shadow-md cursor-pointer ${toneClasses.confirmBtn}`}
                >
                  {pendingDialog.options.confirmLabel || "Confirmar"}
                </button>
              </div>
            ) : (
              <form onSubmit={handlePromptSubmit} className="space-y-3 pt-1">
                {pendingDialog.options.label && (
                  <label
                    htmlFor="ui-feedback-prompt-input"
                    className="block text-[11px] font-bold uppercase tracking-wider text-slate-400"
                  >
                    {pendingDialog.options.label}
                  </label>
                )}

                {pendingDialog.options.multiline ? (
                  <textarea
                    ref={(el) => {
                      promptFieldRef.current = el;
                    }}
                    id="ui-feedback-prompt-input"
                    rows={3}
                    value={promptValue}
                    maxLength={pendingDialog.options.maxLength ?? 400}
                    placeholder={pendingDialog.options.placeholder}
                    onChange={(e) => {
                      setPromptValue(e.target.value);
                      if (promptError) setPromptError(null);
                    }}
                    className="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-700 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-rose-500"
                  />
                ) : (
                  <input
                    ref={(el) => {
                      promptFieldRef.current = el;
                    }}
                    id="ui-feedback-prompt-input"
                    type="text"
                    value={promptValue}
                    maxLength={pendingDialog.options.maxLength ?? 300}
                    placeholder={pendingDialog.options.placeholder}
                    onChange={(e) => {
                      setPromptValue(e.target.value);
                      if (promptError) setPromptError(null);
                    }}
                    className="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-700 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-rose-500"
                  />
                )}

                {promptError && (
                  <p className="text-xs text-red-400 font-medium" role="alert">
                    {promptError}
                  </p>
                )}

                <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-1">
                  <button
                    ref={cancelBtnRef}
                    type="button"
                    onClick={closeCurrentDialogCancelled}
                    className="w-full sm:w-auto px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold transition cursor-pointer"
                  >
                    {pendingDialog.options.cancelLabel || "Cancelar"}
                  </button>
                  <button
                    type="submit"
                    className={`w-full sm:w-auto px-4 py-2.5 rounded-xl text-xs font-bold transition shadow-md cursor-pointer ${toneClasses.confirmBtn}`}
                  >
                    {pendingDialog.options.confirmLabel || "Confirmar"}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}
    </UiFeedbackContext.Provider>
  );
}

/**
 * Hook para mostrar toasts y diálogos accesibles dentro de la interfaz de React.
 */
export function useUiFeedback(): UiFeedbackContextValue {
  const ctx = useContext(UiFeedbackContext);
  if (!ctx) {
    throw new Error("useUiFeedback debe usarse dentro de UiFeedbackProvider.");
  }
  return ctx;
}
