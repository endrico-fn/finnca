import type { ReactNode } from "react";
import { cn } from "@/lib/cn";
import { Panel } from "./Panel";

export interface EmptyStateProps {
  icon?: ReactNode;
  title: string;
  description?: string;
  action?: ReactNode;
  className?: string;
}

export function EmptyState({ icon, title, description, action, className }: EmptyStateProps) {
  return (
    <div
      className={cn(
        "flex min-h-[220px] flex-1 flex-col items-center justify-center px-6 py-10 text-center",
        className,
      )}
    >
      {icon && <div className="mb-2.5 text-ink-muted">{icon}</div>}
      <p className="text-xs font-medium text-ink">{title}</p>
      {description && (
        <p className="mt-1 max-w-sm text-[11px] leading-relaxed text-ink-muted">{description}</p>
      )}
      {action && <div className="mt-4 flex items-center gap-2">{action}</div>}
    </div>
  );
}

export interface LoadingStateProps {
  label: string;
  framed?: boolean;
  className?: string;
}

export function LoadingState({ label, framed = false, className }: LoadingStateProps) {
  const inner = (
    <div
      className={cn(
        "flex min-h-[220px] flex-1 items-center justify-center px-4 py-8 text-center font-mono text-xs text-ink-muted",
        className,
      )}
    >
      {label}
    </div>
  );

  if (framed) {
    return <Panel className="flex min-h-[220px] flex-1">{inner}</Panel>;
  }

  return inner;
}
