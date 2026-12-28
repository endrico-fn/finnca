import { Tooltip as TooltipPrimitive } from "radix-ui";
import { type ComponentPropsWithRef, createContext, useContext } from "react";
import { cn } from "@/lib/cn";
import { platformShortcutKeys } from "@/lib/platform";

export const TOOLTIP_DELAY_MS = 200;

export type TooltipProviderProps = ComponentPropsWithRef<typeof TooltipPrimitive.Provider>;

const TooltipProviderPresenceContext = createContext(false);

export function TooltipProvider({
  delayDuration = TOOLTIP_DELAY_MS,
  ...props
}: TooltipProviderProps) {
  return (
    <TooltipProviderPresenceContext.Provider value={true}>
      <TooltipPrimitive.Provider delayDuration={delayDuration} {...props} />
    </TooltipProviderPresenceContext.Provider>
  );
}

export type TooltipProps = ComponentPropsWithRef<typeof TooltipPrimitive.Root>;

export function Tooltip(props: TooltipProps) {
  const hasProvider = useContext(TooltipProviderPresenceContext);
  if (hasProvider) {
    return <TooltipPrimitive.Root {...props} />;
  }
  // Standalone renders (for example isolated component tests) still need a
  // provider; the application shell supplies the single root provider.
  return (
    <TooltipPrimitive.Provider delayDuration={TOOLTIP_DELAY_MS}>
      <TooltipPrimitive.Root {...props} />
    </TooltipPrimitive.Provider>
  );
}

export const TooltipTrigger = TooltipPrimitive.Trigger;

export interface TooltipContentProps
  extends ComponentPropsWithRef<typeof TooltipPrimitive.Content> {
  shortcut?: string | string[];
}

export function TooltipContent({
  shortcut,
  sideOffset = 6,
  className,
  children,
  ...props
}: TooltipContentProps) {
  const rawKeys = platformShortcutKeys(
    shortcut === undefined ? [] : Array.isArray(shortcut) ? shortcut : [shortcut],
  );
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
          "finnca-tooltip z-[var(--z-tooltip)] inline-flex origin-[var(--radix-tooltip-content-transform-origin)] items-center gap-2 rounded-xs border border-hairline-strong bg-elevated px-2 py-1 text-label font-medium text-ink shadow-popover select-none",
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
                className="inline-flex h-4 min-w-4 items-center justify-center rounded-xs border border-hairline-strong bg-canvas px-1 font-mono text-caption leading-none text-ink-muted"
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
