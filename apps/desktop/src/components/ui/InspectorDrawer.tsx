import { X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { type ReactNode, useEffect, useId } from "react";
import { cn } from "@/lib/cn";
import { DURATION_BASE, DURATION_FAST, EASE_SMOOTH } from "@/lib/motion";
import { Button } from "./Button";

export interface InspectorDrawerProps {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  badge?: ReactNode;
  actions?: ReactNode;
  variant?: "floating" | "docked";
  children: ReactNode;
  className?: string;
}

export function InspectorDrawer({
  open,
  onClose,
  title,
  subtitle,
  badge,
  actions,
  variant = "floating",
  children,
  className,
}: InspectorDrawerProps) {
  const titleId = useId();

  useEffect(() => {
    if (!open) {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) {
        return;
      }
      event.preventDefault();
      onClose();
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [open, onClose]);

  return (
    <AnimatePresence>
      {open ? (
        <>
          <motion.div
            key="inspector-backdrop"
            aria-hidden="true"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, transition: { duration: DURATION_FAST, ease: EASE_SMOOTH } }}
            transition={{ duration: DURATION_BASE, ease: EASE_SMOOTH }}
            onClick={onClose}
            className="fixed inset-0 top-9 bottom-6 z-30 bg-black/50 backdrop-blur-[1px]"
          />
          <motion.aside
            key="inspector-panel"
            role="complementary"
            aria-labelledby={titleId}
            initial={{ opacity: 0, x: 28, scale: variant === "floating" ? 0.99 : 1 }}
            animate={{ opacity: 1, x: 0, scale: 1 }}
            exit={{
              opacity: 0,
              x: 20,
              scale: variant === "floating" ? 0.99 : 1,
              transition: { duration: DURATION_FAST, ease: EASE_SMOOTH },
            }}
            transition={{ duration: DURATION_BASE, ease: EASE_SMOOTH }}
            className={cn(
              variant === "floating"
                ? "fixed top-12 right-3 bottom-9 z-40 flex w-[400px] max-w-[calc(100vw-24px)] flex-col overflow-hidden rounded-md border border-hairline-strong bg-surface text-ink shadow-modal"
                : "fixed top-9 right-0 bottom-6 z-40 flex w-[380px] max-w-[92vw] flex-col border-l border-hairline bg-surface text-ink shadow-modal",
              className,
            )}
          >
            <header className="sticky top-0 z-10 flex shrink-0 items-start justify-between gap-3 border-b border-hairline bg-surface px-4 py-3">
              <div className="min-w-0 flex-1">
                <div className="flex min-w-0 items-center gap-2">
                  <h2
                    id={titleId}
                    className="truncate text-sm font-semibold tracking-tight text-ink"
                  >
                    {title}
                  </h2>
                  {badge !== undefined && <div className="shrink-0">{badge}</div>}
                </div>
                {subtitle !== undefined && subtitle.length > 0 && (
                  <p className="mt-0.5 truncate font-mono text-[11px] text-ink-muted">{subtitle}</p>
                )}
              </div>

              <div className="flex shrink-0 items-center gap-1">
                {actions}
                <Button
                  type="button"
                  variant="icon"
                  size="xs"
                  aria-label="Close inspector"
                  title="Close (Esc)"
                  onClick={onClose}
                >
                  <X aria-hidden="true" className="h-3.5 w-3.5" />
                </Button>
              </div>
            </header>

            <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">{children}</div>
          </motion.aside>
        </>
      ) : null}
    </AnimatePresence>
  );
}
