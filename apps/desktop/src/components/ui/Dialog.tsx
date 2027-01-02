import { X } from "lucide-react";
import { Dialog as DialogPrimitive } from "radix-ui";
import type { ComponentPropsWithRef, HTMLAttributes } from "react";
import { cn } from "@/lib/cn";
import { Button } from "./Button";

export type DialogProps = ComponentPropsWithRef<typeof DialogPrimitive.Root>;

export const Dialog = DialogPrimitive.Root;

export type DialogSize = "sm" | "md" | "lg" | "xl";

const DIALOG_SIZE_CLASSES: Record<DialogSize, string> = {
  sm: "max-w-sm",
  md: "max-w-lg",
  lg: "max-w-2xl",
  xl: "max-w-3xl",
};

export interface DialogContentProps extends ComponentPropsWithRef<typeof DialogPrimitive.Content> {
  size?: DialogSize;
  showCloseButton?: boolean;
}

export function DialogContent({
  size = "md",
  showCloseButton = true,
  className,
  children,
  ...props
}: DialogContentProps) {
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay className="finnca-overlay fixed inset-0 z-[var(--z-modal)] flex items-center justify-center bg-backdrop p-4">
        <DialogPrimitive.Content
          className={cn(
            "finnca-dialog relative flex max-h-[calc(100vh-2rem)] w-full flex-col overflow-hidden rounded-xs border border-hairline-strong bg-surface text-ink shadow-modal focus:outline-none focus-visible:ring-2 focus-visible:ring-accent",
            DIALOG_SIZE_CLASSES[size],
            className,
          )}
          {...props}
        >
          {showCloseButton && (
            <DialogPrimitive.Close asChild>
              <Button
                variant="icon"
                size="xs"
                aria-label="Close dialog"
                className="absolute top-3 right-3 z-[var(--z-sticky)]"
              >
                <X aria-hidden="true" className="h-3.5 w-3.5" />
              </Button>
            </DialogPrimitive.Close>
          )}
          {children}
        </DialogPrimitive.Content>
      </DialogPrimitive.Overlay>
    </DialogPrimitive.Portal>
  );
}

export function DialogHeader({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        "flex shrink-0 flex-col gap-1 border-b border-hairline px-5 py-3.5 pr-10",
        className,
      )}
      {...props}
    />
  );
}

export type DialogTitleProps = ComponentPropsWithRef<typeof DialogPrimitive.Title>;

export function DialogTitle({ className, ...props }: DialogTitleProps) {
  return (
    <DialogPrimitive.Title
      className={cn("text-sm font-semibold tracking-tight text-ink", className)}
      {...props}
    />
  );
}

export type DialogDescriptionProps = ComponentPropsWithRef<typeof DialogPrimitive.Description>;

export function DialogDescription({ className, ...props }: DialogDescriptionProps) {
  return (
    <DialogPrimitive.Description
      className={cn("text-xs leading-relaxed text-ink-muted", className)}
      {...props}
    />
  );
}

export function DialogBody({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={cn("min-h-0 flex-auto overflow-y-auto px-5 py-4", className)} {...props} />
  );
}

export function DialogFooter({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        "flex shrink-0 items-center justify-end gap-2 border-t border-hairline bg-canvas/40 px-5 py-3",
        className,
      )}
      {...props}
    />
  );
}
