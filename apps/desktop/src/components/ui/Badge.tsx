import type { HTMLAttributes, Ref } from "react";
import { cn } from "@/lib/cn";

export type BadgeTone = "neutral" | "accent" | "positive" | "negative" | "warning" | "info";

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  tone?: BadgeTone;
  mono?: boolean;
  size?: "xs" | "sm";
  ref?: Ref<HTMLSpanElement>;
}

const TONE_CLASSES: Record<BadgeTone, string> = {
  neutral: "bg-elevated text-ink-secondary border-hairline-strong",
  accent: "bg-accent-subtle text-accent border-accent-border",
  positive: "bg-positive-subtle text-positive border-positive-border",
  negative: "bg-negative-subtle text-negative border-negative-border",
  warning: "bg-warning-subtle text-warning border-warning-border",
  info: "bg-info-subtle text-info border-info-border",
};

const SIZE_CLASSES: Record<"xs" | "sm", string> = {
  xs: "px-1.5 py-0.5 text-[10px]",
  sm: "px-2 py-0.5 text-[11px]",
};

/**
 * Compact semantic pill badge for currency codes, policies, and status indicators.
 */
export function Badge({
  tone = "neutral",
  mono = false,
  size = "sm",
  className,
  ref,
  ...props
}: BadgeProps) {
  return (
    <span
      ref={ref}
      className={cn(
        "inline-flex items-center gap-1 rounded-xs border font-medium leading-none whitespace-nowrap select-none",
        TONE_CLASSES[tone],
        SIZE_CLASSES[size],
        mono && "font-mono tabular-nums",
        className,
      )}
      {...props}
    />
  );
}
