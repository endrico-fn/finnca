import { cva, type VariantProps } from "class-variance-authority";
import type { HTMLAttributes, Ref } from "react";
import { cn } from "@/lib/cn";

const statusLabelVariants = cva(
  "inline-flex items-center gap-1.5 whitespace-nowrap select-none font-mono text-caption font-medium uppercase tracking-[0.06em] tabular-nums",
  {
    variants: {
      tone: {
        neutral: "text-ink-muted",
        accent: "text-accent",
        positive: "text-positive",
        negative: "text-negative",
        warning: "text-warning",
        info: "text-info",
      },
    },
    defaultVariants: {
      tone: "neutral",
    },
  },
);

const statusDotVariants = cva("h-1.5 w-1.5 shrink-0 rounded-full", {
  variants: {
    tone: {
      neutral: "bg-ink-muted",
      accent: "bg-accent",
      positive: "bg-positive",
      negative: "bg-negative",
      warning: "bg-warning",
      info: "bg-info",
    },
    pulse: {
      true: "animate-pulse",
      false: "",
    },
  },
  defaultVariants: {
    tone: "neutral",
    pulse: false,
  },
});

export type StatusTone = NonNullable<VariantProps<typeof statusLabelVariants>["tone"]>;

export interface StatusProps extends HTMLAttributes<HTMLSpanElement> {
  label: string;
  tone?: StatusTone;
  pulse?: boolean;
  ref?: Ref<HTMLSpanElement>;
}

export function Status({
  label,
  tone = "neutral",
  pulse = false,
  className,
  ref,
  ...props
}: StatusProps) {
  return (
    <span ref={ref} className={cn(statusLabelVariants({ tone }), className)} {...props}>
      <span aria-hidden="true" className={statusDotVariants({ tone, pulse })} />
      <span>{label}</span>
    </span>
  );
}
