import * as DialogPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import type { ComponentPropsWithRef, HTMLAttributes } from "react";
import { cn } from "@/lib/cn";
import { Button } from "./Button";

export type DialogProps = ComponentPropsWithRef<typeof DialogPrimitive.Root>;

/**
 * Accessible Radix Dialog root driving native `data-[state=open|closed]` transitions.
 */
export const Dialog = DialogPrimitive.Root;
export const DialogTrigger = DialogPrimitive.Trigger;
export const DialogClose = DialogPrimitive.Close;

export type DialogSize = "sm" | "md" | "lg";

const DIALOG_SIZE_CLASSES: Record<DialogSize, string> = {
  sm: "max-w-sm",
  md: "max-w-lg",
  lg: "max-w-2xl",
};

export interface DialogContentProps extends ComponentPropsWithRef<typeof DialogPrimitive.Content> {
  size?: DialogSize;
  showCloseButton?: boolean;
}

/**
 * Zero-flicker utilitarian modal container rendered directly inside a Radix Portal
 * with GPU-composited enter/exit animations bound to `data-state`.
 */
export function DialogContent({
  size = "md",
  showCloseButton = true,
  className,
  children,
  ...props
}: DialogContentProps) {
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay className="finnca-overlay fixed inset-0 z-50 bg-backdrop" />
      <DialogPrimitive.Content
        className={cn(
          "finnca-dialog fixed inset-0 z-50 m-auto h-fit max-h-[calc(100vh-2rem)] w-[calc(100%-2rem)] overflow-y-auto rounded-xs border border-hairline-strong bg-surface text-ink shadow-modal focus:outline-none",
          DIALOG_SIZE_CLASSES[size],
          className,
        )}
        {...props}
      >
        {children}
        {showCloseButton && (
          <DialogPrimitive.Close asChild>
            <Button
              variant="icon"
              size="xs"
              aria-label="Close dialog"
              className="absolute top-3 right-3"
            >
              <X aria-hidden="true" className="h-3.5 w-3.5" />
            </Button>
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  );
}

/**
 * Header strip for a modal dialog containing title and description.
 */
export function DialogHeader({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn("flex flex-col gap-1 border-b border-hairline px-5 py-3.5 pr-10", className)}
      {...props}
    />
  );
}

export type DialogTitleProps = ComponentPropsWithRef<typeof DialogPrimitive.Title>;

/**
 * Primary heading inside `DialogHeader`.
 */
export function DialogTitle({ className, ...props }: DialogTitleProps) {
  return (
    <DialogPrimitive.Title
      className={cn("text-sm font-semibold tracking-tight text-ink", className)}
      {...props}
    />
  );
}

export type DialogDescriptionProps = ComponentPropsWithRef<typeof DialogPrimitive.Description>;

/**
 * Secondary explanatory text inside `DialogHeader`.
 */
export function DialogDescription({ className, ...props }: DialogDescriptionProps) {
  return (
    <DialogPrimitive.Description
      className={cn("text-xs leading-relaxed text-ink-muted", className)}
      {...props}
    />
  );
}

/**
 * Main content body of a modal dialog.
 */
export function DialogBody({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("px-5 py-4", className)} {...props} />;
}

/**
 * Footer action bar of a modal dialog.
 */
export function DialogFooter({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        "flex items-center justify-end gap-2 border-t border-hairline bg-canvas/40 px-5 py-3",
        className,
      )}
      {...props}
    />
  );
}
