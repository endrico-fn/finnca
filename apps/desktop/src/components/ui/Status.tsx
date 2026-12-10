import type { HTMLAttributes, Ref } from "react";
import { cn } from "@/lib/cn";

export type StatusTone = "neutral" | "accent" | "positive" | "negative" | "warning" | "info";

export interface StatusProps extends HTMLAttributes<HTMLSpanElement> {
  label: string;
  tone?: StatusTone;
  pulse?: boolean;
  ref?: Ref<HTMLSpanElement>;
}

const DOT_CLASSES: Record<StatusTone, string> = {
  neutral: "bg-ink-muted",
  accent: "bg-accent",
  positive: "bg-positive",
  negative: "bg-negative",
  warning: "bg-warning",
  info: "bg-info",
};

const LABEL_CLASSES: Record<StatusTone, string> = {
  neutral: "text-ink-muted",
  accent: "text-accent",
  positive: "text-positive",
  negative: "text-negative",
  warning: "text-warning",
  info: "text-info",
};

/**
 * Utilitarian status indicator pairing a crisp 6px dot with an uppercase monospace label.
 */
export function Status({
  label,
  tone = "neutral",
  pulse = false,
  className,
  ref,
  ...props
}: StatusProps) {
  return (
    <span
      ref={ref}
      className={cn(
        "inline-flex items-center gap-1.5 whitespace-nowrap select-none font-mono text-[10px] font-medium uppercase tracking-[0.06em] tabular-nums",
        LABEL_CLASSES[tone],
        className,
      )}
      {...props}
    >
      <span
        aria-hidden="true"
        className={cn(
          "h-1.5 w-1.5 shrink-0 rounded-full",
          DOT_CLASSES[tone],
          pulse && "animate-pulse",
        )}
      />
      <span>{label}</span>
    </span>
  );
}
