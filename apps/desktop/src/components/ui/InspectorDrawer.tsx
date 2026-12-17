import { X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { type ReactNode, useEffect, useId } from "react";
import { cn } from "@/lib/cn";
import { DURATION_FAST, EASE_IN_EXPO, SPRING_PANEL } from "@/lib/motion";
import { Button } from "./Button";

export interface InspectorDrawerProps {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  badge?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}

/**
 * Modeless 380px right-docked utilitarian inspector panel with 1px left border,
 * spring horizontal slide transition, sticky header, Escape handling, and scrollable body.
 */
export function InspectorDrawer({
  open,
  onClose,
  title,
  subtitle,
  badge,
  actions,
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
        <motion.aside
          role="complementary"
          aria-labelledby={titleId}
          initial={{ opacity: 0, x: 28 }}
          animate={{ opacity: 1, x: 0 }}
          exit={{ opacity: 0, x: 20, transition: { duration: DURATION_FAST, ease: EASE_IN_EXPO } }}
          transition={SPRING_PANEL}
          className={cn(
            "fixed top-9 right-0 bottom-6 z-30 flex w-[380px] max-w-[92vw] flex-col border-l border-hairline bg-surface text-ink shadow-modal",
            className,
          )}
        >
          <header className="sticky top-0 z-10 flex shrink-0 items-start justify-between gap-3 border-b border-hairline bg-surface px-4 py-3">
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 items-center gap-2">
                <h2 id={titleId} className="truncate text-sm font-semibold tracking-tight text-ink">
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
      ) : null}
    </AnimatePresence>
  );
}
