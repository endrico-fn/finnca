import { AlertCircle, AlertTriangle, CheckCircle2, Info, X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { type ReactNode, useEffect } from "react";
import { cn } from "@/lib/cn";
import { DURATION_FAST, EASE_IN_EXPO, SPRING_TOAST } from "@/lib/motion";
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

export interface ToastCardProps {
  toast: ToastItem;
  onDismiss: (id: string) => void;
  autoDismissMs?: number;
}

/**
 * Single animated notification toast item.
 */
export function ToastCard({ toast, onDismiss, autoDismissMs = 5000 }: ToastCardProps) {
  useEffect(() => {
    if (autoDismissMs <= 0) {
      return;
    }
    const timer = window.setTimeout(() => {
      onDismiss(toast.id);
    }, autoDismissMs);
    return () => {
      window.clearTimeout(timer);
    };
  }, [autoDismissMs, onDismiss, toast.id]);

  const role = toast.tone === "negative" || toast.tone === "warning" ? "alert" : "status";

  return (
    <motion.div
      layout
      role={role}
      initial={{ opacity: 0, y: 10, scale: 0.98 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{
        opacity: 0,
        x: 16,
        scale: 0.98,
        transition: { duration: DURATION_FAST, ease: EASE_IN_EXPO },
      }}
      transition={SPRING_TOAST}
      className={cn(
        "pointer-events-auto flex items-start gap-2.5 rounded-xs border p-3 text-ink shadow-popover",
        TONE_CONTAINER_CLASSES[toast.tone],
      )}
    >
      <span className="mt-0.5">{renderToneIcon(toast.tone)}</span>
      <div className="min-w-0 flex-1">
        <div className="text-xs font-medium leading-snug text-ink">{toast.title}</div>
        {toast.description && (
          <div className="mt-0.5 text-[11px] leading-snug text-ink-muted">{toast.description}</div>
        )}
      </div>
      <button
        type="button"
        aria-label="Dismiss notification"
        onClick={() => onDismiss(toast.id)}
        className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-xs text-ink-muted transition-colors hover:bg-hover hover:text-ink cursor-pointer"
      >
        <X aria-hidden="true" className="h-3.5 w-3.5" />
      </button>
    </motion.div>
  );
}

export interface ToastViewportProps {
  autoDismissMs?: number;
  className?: string;
}

/**
 * Fixed notification viewport subscribing to `useUiStore.toasts`.
 */
export function ToastViewport({ autoDismissMs = 5000, className }: ToastViewportProps) {
  const toasts = useUiStore((state) => state.toasts);
  const dismissToast = useUiStore((state) => state.dismissToast);

  return (
    <section
      aria-live="polite"
      aria-label="Notifications"
      className={cn(
        "pointer-events-none fixed right-4 bottom-10 z-50 flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-2",
        className,
      )}
    >
      <AnimatePresence initial={false}>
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
