import * as DialogPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import {
  type ComponentPropsWithRef,
  createContext,
  type HTMLAttributes,
  useContext,
  useState,
} from "react";
import { cn } from "@/lib/cn";
import { Button } from "./Button";

const DialogOpenContext = createContext<boolean>(false);

export type DialogProps = ComponentPropsWithRef<typeof DialogPrimitive.Root>;

/**
 * Accessible Radix Dialog root synchronized with Motion enter/exit context.
 */
export function Dialog({ open, defaultOpen = false, onOpenChange, ...props }: DialogProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen);
  const isControlled = open !== undefined;
  const resolvedOpen = isControlled ? open : uncontrolledOpen;

  const handleOpenChange = (nextOpen: boolean) => {
    if (!isControlled) {
      setUncontrolledOpen(nextOpen);
    }
    onOpenChange?.(nextOpen);
  };

  return (
    <DialogOpenContext.Provider value={resolvedOpen}>
      <DialogPrimitive.Root open={resolvedOpen} onOpenChange={handleOpenChange} {...props} />
    </DialogOpenContext.Provider>
  );
}

export const DialogTrigger = DialogPrimitive.Trigger;
export const DialogClose = DialogPrimitive.Close;

export type DialogSize = "sm" | "md" | "lg";

const DIALOG_SIZE_CLASSES: Record<DialogSize, string> = {
  sm: "max-w-sm",
  md: "max-w-lg",
  lg: "max-w-2xl",
};

export interface DialogContentProps
  extends Omit<ComponentPropsWithRef<typeof DialogPrimitive.Content>, "forceMount"> {
  size?: DialogSize;
  showCloseButton?: boolean;
}

/**
 * Animated utilitarian modal container rendered over an opaque dark backdrop.
 */
export function DialogContent({
  size = "md",
  showCloseButton = true,
  className,
  children,
  ...props
}: DialogContentProps) {
  const open = useContext(DialogOpenContext);

  return (
    <AnimatePresence>
      {open ? (
        <DialogPrimitive.Portal forceMount>
          <DialogPrimitive.Overlay forceMount asChild>
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.14 }}
              className="fixed inset-0 z-50 bg-backdrop"
            />
          </DialogPrimitive.Overlay>
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
            <DialogPrimitive.Content forceMount asChild {...props}>
              <motion.div
                initial={{ opacity: 0, y: 6, scale: 0.99 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 4, scale: 0.99 }}
                transition={{ duration: 0.16, ease: [0.2, 0.8, 0.2, 1] }}
                className={cn(
                  "relative w-full rounded-lg border border-hairline-strong bg-surface text-ink shadow-modal focus:outline-none",
                  DIALOG_SIZE_CLASSES[size],
                  className,
                )}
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
              </motion.div>
            </DialogPrimitive.Content>
          </div>
        </DialogPrimitive.Portal>
      ) : null}
    </AnimatePresence>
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
