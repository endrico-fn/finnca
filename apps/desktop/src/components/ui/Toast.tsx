import { AlertCircle, AlertTriangle, CheckCircle2, Info, X } from "lucide-react";
import { AnimatePresence, m } from "motion/react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { cn } from "@/lib/cn";
import { FINNCA_EASE_ENTER } from "@/lib/motion";
import { type ToastItem, type ToastTone, useUiStore } from "@/stores/uiStore";

const TONE_CONTAINER_CLASSES: Record<ToastTone, string> = {
  neutral: "border-hairline-strong bg-elevated",
  positive: "border-positive-border bg-elevated",
  warning: "border-warning-border bg-elevated",
  negative: "border-negative-border bg-elevated",
};

const TONE_ICON_CLASSES: Record<ToastTone, string> = {
  neutral: "text-info",
  positive: "text-positive",
  warning: "text-warning",
  negative: "text-negative",
};

function renderToneIcon(tone: ToastTone): ReactNode {
  const iconClass = cn("h-4 w-4 shrink-0", TONE_ICON_CLASSES[tone]);
  switch (tone) {
    case "positive":
      return <CheckCircle2 aria-hidden="true" className={iconClass} />;
    case "warning":
      return <AlertTriangle aria-hidden="true" className={iconClass} />;
    case "negative":
      return <AlertCircle aria-hidden="true" className={iconClass} />;
    case "neutral":
      return <Info aria-hidden="true" className={iconClass} />;
    default: {
      const exhaustive: never = tone;
      return exhaustive;
    }
  }
}

interface ToastCardProps {
  toast: ToastItem;
  onDismiss: (id: string) => void;
  autoDismissMs?: number;
}

function ToastCard({ toast, onDismiss, autoDismissMs = 5000 }: ToastCardProps) {
  const [isPaused, setIsPaused] = useState(false);
  const deadlineRef = useRef(toast.updatedAt + autoDismissMs);
  const anchorRef = useRef(toast.updatedAt);
  const pausedAtRef = useRef<number | null>(null);

  useEffect(() => {
    if (autoDismissMs <= 0) {
      return;
    }

    // A re-pushed toast restarts its full lifetime.
    if (anchorRef.current !== toast.updatedAt) {
      anchorRef.current = toast.updatedAt;
      deadlineRef.current = toast.updatedAt + autoDismissMs;
    }

    // Hover/focus pauses by shifting the deadline forward on resume.
    if (isPaused) {
      if (pausedAtRef.current === null) {
        pausedAtRef.current = Date.now();
      }
      return;
    }
    if (pausedAtRef.current !== null) {
      deadlineRef.current += Date.now() - pausedAtRef.current;
      pausedAtRef.current = null;
    }

    const remainingMs = deadlineRef.current - Date.now();
    if (remainingMs <= 0) {
      onDismiss(toast.id);
      return;
    }

    const timer = window.setTimeout(() => {
      onDismiss(toast.id);
    }, remainingMs);
    return () => {
      window.clearTimeout(timer);
    };
  }, [autoDismissMs, isPaused, onDismiss, toast.id, toast.updatedAt]);

  const role = toast.tone === "negative" || toast.tone === "warning" ? "alert" : "status";

  return (
    <m.div
      layout
      initial={{ opacity: 0, y: 10, scale: 0.98 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: 6, scale: 0.98 }}
      transition={{ duration: 0.16, ease: FINNCA_EASE_ENTER }}
      role={role}
      onMouseEnter={() => setIsPaused(true)}
      onMouseLeave={() => setIsPaused(false)}
      onFocus={() => setIsPaused(true)}
      onBlur={() => setIsPaused(false)}
      className={cn(
        "pointer-events-auto flex items-start gap-2.5 rounded-xs border p-3 text-ink shadow-popover",
        TONE_CONTAINER_CLASSES[toast.tone],
      )}
    >
      <span className="mt-0.5">{renderToneIcon(toast.tone)}</span>
      <div className="min-w-0 flex-1">
        <div className="text-xs font-medium leading-snug text-ink">{toast.title}</div>
        {toast.description && (
          <div className="mt-0.5 text-label leading-snug text-ink-muted">{toast.description}</div>
        )}
      </div>
      <button
        type="button"
        aria-label="Dismiss notification"
        onClick={() => onDismiss(toast.id)}
        className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-xs text-ink-muted transition-colors hover:bg-hover hover:text-ink cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
      >
        <X aria-hidden="true" className="h-3.5 w-3.5" />
      </button>
    </m.div>
  );
}

export interface ToastViewportProps {
  autoDismissMs?: number;
  className?: string;
}

export function ToastViewport({ autoDismissMs = 5000, className }: ToastViewportProps) {
  const toasts = useUiStore((state) => state.toasts);
  const dismissToast = useUiStore((state) => state.dismissToast);

  return (
    <section
      aria-label="Notifications"
      className={cn(
        "pointer-events-none fixed right-4 bottom-[calc(var(--spacing-statusline)+12px)] z-[var(--z-toast)] flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-2",
        className,
      )}
    >
      <AnimatePresence mode="popLayout" initial={false}>
        {toasts.map((toast) => (
          <ToastCard
            key={toast.id}
            toast={toast}
            onDismiss={dismissToast}
            autoDismissMs={autoDismissMs}
          />
        ))}
      </AnimatePresence>
    </section>
  );
}
