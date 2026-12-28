import { X } from "lucide-react";
import { Dialog as DialogPrimitive } from "radix-ui";
import type { ReactNode } from "react";
import { cn } from "@/lib/cn";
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
  return (
    <DialogPrimitive.Root
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          onClose();
        }
      }}
    >
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="finnca-overlay fixed inset-0 top-[var(--spacing-topbar)] bottom-[var(--spacing-statusline)] z-[var(--z-drawer)] bg-backdrop backdrop-blur-[1px]" />
        <DialogPrimitive.Content
          aria-describedby={undefined}
          className={cn(
            "finnca-drawer fixed z-[var(--z-drawer)] flex flex-col overflow-hidden bg-surface text-ink shadow-modal focus:outline-none focus-visible:ring-2 focus-visible:ring-accent",
            variant === "floating"
              ? "top-[calc(var(--spacing-topbar)+12px)] right-3 bottom-[calc(var(--spacing-statusline)+12px)] w-[400px] max-w-[calc(100vw-24px)] rounded-xs border border-hairline-strong"
              : "top-[var(--spacing-topbar)] right-0 bottom-[var(--spacing-statusline)] w-[380px] max-w-[92vw] border-l border-hairline",
            className,
          )}
        >
          <header className="sticky top-0 z-[var(--z-sticky)] flex shrink-0 items-start justify-between gap-3 border-b border-hairline bg-surface px-4 py-3">
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 items-center gap-2">
                <DialogPrimitive.Title asChild>
                  <h2 className="truncate text-sm font-semibold tracking-tight text-ink">
                    {title}
                  </h2>
                </DialogPrimitive.Title>
                {badge !== undefined && <div className="shrink-0">{badge}</div>}
              </div>
              {subtitle !== undefined && subtitle.length > 0 && (
                <p className="mt-0.5 truncate font-mono text-label text-ink-muted">{subtitle}</p>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-1">
              {actions}
              <Button
                type="button"
                variant="icon"
                size="xs"
                aria-label="Close inspector"
                onClick={onClose}
              >
                <X aria-hidden="true" className="h-3.5 w-3.5" />
              </Button>
            </div>
          </header>

          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">{children}</div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
