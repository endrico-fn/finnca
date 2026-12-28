import { cva, type VariantProps } from "class-variance-authority";
import type { HTMLAttributes, Ref } from "react";
import { cn } from "@/lib/cn";

const badgeVariants = cva(
  "inline-flex items-center gap-1 rounded-xs border font-medium leading-none whitespace-nowrap select-none",
  {
    variants: {
      tone: {
        neutral: "bg-elevated text-ink-secondary border-hairline-strong",
        accent: "bg-accent-subtle text-accent border-accent-border",
        positive: "bg-positive-subtle text-positive border-positive-border",
        negative: "bg-negative-subtle text-negative border-negative-border",
        warning: "bg-warning-subtle text-warning border-warning-border",
        info: "bg-info-subtle text-info border-info-border",
      },
      size: {
        xs: "px-1.5 py-0.5 text-caption",
        sm: "px-2 py-0.5 text-label",
      },
      mono: {
        true: "font-mono tabular-nums",
        false: "",
      },
    },
    defaultVariants: {
      tone: "neutral",
      size: "sm",
      mono: false,
    },
  },
);

export type BadgeTone = NonNullable<VariantProps<typeof badgeVariants>["tone"]>;

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  tone?: BadgeTone;
  mono?: boolean;
  size?: "xs" | "sm";
  ref?: Ref<HTMLSpanElement>;
}

export function Badge({
  tone = "neutral",
  mono = false,
  size = "sm",
  className,
  ref,
  ...props
}: BadgeProps) {
  return (
    <span ref={ref} className={cn(badgeVariants({ tone, size, mono }), className)} {...props} />
  );
}
