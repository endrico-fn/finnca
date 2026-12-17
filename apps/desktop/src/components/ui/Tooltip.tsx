import * as TooltipPrimitive from "@radix-ui/react-tooltip";
import type { ComponentPropsWithRef } from "react";
import { cn } from "@/lib/cn";

export type TooltipProviderProps = ComponentPropsWithRef<typeof TooltipPrimitive.Provider>;

/**
 * Shared Radix Tooltip provider with desktop-snappy default hover delay.
 */
export function TooltipProvider({ delayDuration = 250, ...props }: TooltipProviderProps) {
  return <TooltipPrimitive.Provider delayDuration={delayDuration} {...props} />;
}

export const Tooltip = TooltipPrimitive.Root;
export const TooltipTrigger = TooltipPrimitive.Trigger;

export interface TooltipContentProps
  extends ComponentPropsWithRef<typeof TooltipPrimitive.Content> {
  shortcut?: string | string[];
}

/**
 * High-contrast dark tooltip surface with optional monospace keyboard shortcut pills.
 */
export function TooltipContent({
  shortcut,
  sideOffset = 6,
  className,
  children,
  ...props
}: TooltipContentProps) {
  const rawKeys = shortcut === undefined ? [] : Array.isArray(shortcut) ? shortcut : [shortcut];
  const seenCounts = new Map<string, number>();
  const keyedShortcuts = rawKeys.map((keyLabel) => {
    const count = (seenCounts.get(keyLabel) ?? 0) + 1;
    seenCounts.set(keyLabel, count);
    return { id: `${keyLabel}#${count}`, keyLabel };
  });

  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Content
        sideOffset={sideOffset}
        className={cn(
          "finnca-tooltip z-50 inline-flex origin-[var(--radix-tooltip-content-transform-origin)] items-center gap-2 rounded-xs border border-hairline-strong bg-elevated px-2 py-1 text-[11px] font-medium text-ink shadow-popover select-none",
          className,
        )}
        {...props}
      >
        <span>{children}</span>
        {keyedShortcuts.length > 0 && (
          <span className="inline-flex items-center gap-0.5">
            {keyedShortcuts.map((item) => (
              <kbd
                key={item.id}
                className="inline-flex h-4 min-w-4 items-center justify-center rounded-xs border border-hairline-strong bg-canvas px-1 font-mono text-[10px] leading-none text-ink-muted"
              >
                {item.keyLabel}
              </kbd>
            ))}
          </span>
        )}
      </TooltipPrimitive.Content>
    </TooltipPrimitive.Portal>
  );
}
