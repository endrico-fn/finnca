import { cva, type VariantProps } from "class-variance-authority";
import type { ReactNode } from "react";
import { cn } from "@/lib/cn";
import { Button } from "./Button";

const alertBannerVariants = cva(
  "flex flex-wrap items-center justify-between gap-3 rounded-xs border px-3.5 py-2 text-xs",
  {
    variants: {
      tone: {
        negative: "border-negative-border bg-negative-subtle text-negative",
        warning: "border-warning-border bg-warning-subtle text-warning",
        info: "border-info-border bg-info-subtle text-info",
        positive: "border-positive-border bg-positive-subtle text-positive",
      },
      borderless: {
        true: "rounded-none border-x-0 border-t-0",
        false: "",
      },
    },
    defaultVariants: {
      tone: "negative",
      borderless: false,
    },
  },
);

export type AlertBannerTone = NonNullable<VariantProps<typeof alertBannerVariants>["tone"]>;

export interface AlertBannerProps {
  tone?: AlertBannerTone;
  borderless?: boolean;
  role?: "alert" | "status";
  ariaLabel?: string;
  icon?: ReactNode;
  children: ReactNode;
  onRetry?: () => void;
  action?: ReactNode;
  className?: string;
}

export function AlertBanner({
  tone = "negative",
  borderless = false,
  role = "alert",
  ariaLabel,
  icon,
  children,
  onRetry,
  action,
  className,
}: AlertBannerProps) {
  const content = (
    <>
      <div className="flex min-w-0 flex-1 items-center gap-2.5">
        {icon && <span className="shrink-0">{icon}</span>}
        <div className="min-w-0 flex-1">{children}</div>
      </div>
      {(onRetry || action) && (
        <div className="flex shrink-0 items-center gap-2">
          {action}
          {onRetry && (
            <Button type="button" size="xs" variant="secondary" onClick={onRetry}>
              Retry
            </Button>
          )}
        </div>
      )}
    </>
  );

  if (role === "status") {
    return (
      <output
        aria-label={ariaLabel}
        className={cn(alertBannerVariants({ tone, borderless }), className)}
      >
        {content}
      </output>
    );
  }

  return (
    <div
      role="alert"
      aria-label={ariaLabel}
      className={cn(alertBannerVariants({ tone, borderless }), className)}
    >
      {content}
    </div>
  );
}
