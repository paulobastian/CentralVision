import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { AlertTriangle, CheckCircle2, Info, X } from "lucide-react";
import { cx } from "./ui";

type Tone = "success" | "error" | "info" | "warning";
type Toast = { id: number; tone: Tone; message: string };

const ToastContext = createContext<{ notify: (message: string, tone?: Tone) => void } | null>(null);

let nextId = 1;

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const dismiss = useCallback((id: number) => setToasts((t) => t.filter((x) => x.id !== id)), []);
  const notify = useCallback(
    (message: string, tone: Tone = "info") => {
      const id = nextId++;
      setToasts((t) => [...t.slice(-4), { id, tone, message }]);
      setTimeout(() => dismiss(id), tone === "error" ? 8000 : 4500);
    },
    [dismiss],
  );
  const value = useMemo(() => ({ notify }), [notify]);
  const icons = { success: CheckCircle2, error: AlertTriangle, warning: AlertTriangle, info: Info };
  const tones = { success: "border-success/40", error: "border-danger/50", warning: "border-warning/50", info: "border-primary/40" };
  const iconTones = { success: "text-success", error: "text-danger", warning: "text-warning", info: "text-primary" };

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div aria-live="polite" className="pointer-events-none fixed right-3 bottom-3 z-[100] flex w-[min(92vw,380px)] flex-col gap-2">
        {toasts.map((t) => {
          const Icon = icons[t.tone];
          return (
            <div key={t.id} role={t.tone === "error" ? "alert" : "status"} className={cx("pointer-events-auto flex items-start gap-3 rounded-lg border bg-surface p-3 text-sm shadow-lg", tones[t.tone])}>
              <Icon className={cx("mt-0.5 size-4 shrink-0", iconTones[t.tone])} aria-hidden />
              <p className="flex-1">{t.message}</p>
              <button type="button" aria-label="Fechar notificação" onClick={() => dismiss(t.id)} className="text-muted hover:text-text">
                <X className="size-4" />
              </button>
            </div>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast() {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error("useToast fora do ToastProvider");
  return ctx.notify;
}
