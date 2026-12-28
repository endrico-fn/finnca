import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

export interface KpiCardProps {
  label: string;
  value: ReactNode;
  valueClassName?: string;
  subtitle?: ReactNode;
  badge?: ReactNode;
  className?: string;
}

export function KpiCard({
  label,
  value,
  valueClassName,
  subtitle,
  badge,
  className,
}: KpiCardProps) {
  return (
    <div
      className={cn(
        "rounded-xs border border-hairline bg-surface px-[var(--space-cell-x)] py-[var(--space-cell-y)]",
        className,
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono text-caption uppercase tracking-[0.07em] text-ink-muted">
          {label}
        </span>
        {badge}
      </div>
      <div
        className={cn(
          "mt-1 font-mono text-base font-semibold tracking-tight text-ink tabular-nums",
          valueClassName,
        )}
      >
        {value}
      </div>
      {subtitle && (
        <div className="mt-0.5 truncate font-mono text-caption text-ink-muted tabular-nums">
          {subtitle}
        </div>
      )}
    </div>
  );
}
