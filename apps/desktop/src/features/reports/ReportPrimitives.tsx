import type { ReactNode } from "react";
import { Button, Panel } from "@/components/ui";
import { cn } from "@/lib/cn";

export interface ReportKpiCardProps {
  label: string;
  value: ReactNode;
  valueClassName?: string;
  subtitle?: ReactNode;
  badge?: ReactNode;
}

/**
 * Uniform compact KPI card shared across all financial statement tabs.
 */
export function ReportKpiCard({
  label,
  value,
  valueClassName,
  subtitle,
  badge,
}: ReportKpiCardProps) {
  return (
    <Panel className="px-3.5 py-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono text-[10px] uppercase tracking-[0.07em] text-ink-muted">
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
        <div className="mt-0.5 truncate font-mono text-[10px] text-ink-muted tabular-nums">
          {subtitle}
        </div>
      )}
    </Panel>
  );
}

export interface ReportErrorAlertProps {
  message: string;
  onRetry: () => void;
}

/**
 * Consistent inline error banner with retry button for financial statement tabs.
 */
export function ReportErrorAlert({ message, onRetry }: ReportErrorAlertProps) {
  return (
    <div
      role="alert"
      className="flex items-center justify-between gap-3 rounded-xs border border-negative-border bg-negative-subtle px-3.5 py-2 text-xs text-negative"
    >
      <span>{message}</span>
      <Button size="xs" variant="secondary" onClick={onRetry}>
        Retry
      </Button>
    </div>
  );
}

export interface ReportLoadingStateProps {
  label: string;
}

/**
 * Consistent loading placeholder for financial statement tabs.
 */
export function ReportLoadingState({ label }: ReportLoadingStateProps) {
  return <Panel className="px-4 py-8 text-center font-mono text-xs text-ink-muted">{label}</Panel>;
}

export interface ShareRatioResult {
  pct: number | null;
  label: string;
}

/**
 * Computes a safe 1-decimal percentage ratio (`part / total * 100`) respecting Privacy Mode.
 */
export function computeShareRatio(
  partMinor: number,
  totalMinor: number,
  privacyMode: boolean,
): ShareRatioResult {
  if (privacyMode) {
    return { pct: null, label: "••••••" };
  }
  if (totalMinor === 0) {
    return { pct: null, label: "—" };
  }
  const pct = (partMinor / totalMinor) * 100;
  if (!Number.isFinite(pct)) {
    return { pct: null, label: "—" };
  }
  return { pct, label: `${pct.toFixed(1)}%` };
}
