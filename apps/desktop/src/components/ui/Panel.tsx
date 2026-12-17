import type { HTMLAttributes, ReactNode, Ref } from "react";
import { cn } from "@/lib/cn";

export interface PanelProps extends HTMLAttributes<HTMLDivElement> {
  elevated?: boolean;
  ref?: Ref<HTMLDivElement>;
}

/**
 * Flat structural surface container bounded by a 1px hairline border.
 */
export function Panel({ elevated = false, className, ref, ...props }: PanelProps) {
  return (
    <div
      ref={ref}
      className={cn(
        "rounded-xs border border-hairline",
        elevated ? "bg-elevated" : "bg-surface",
        className,
      )}
      {...props}
    />
  );
}

export interface PanelHeaderProps extends Omit<HTMLAttributes<HTMLDivElement>, "title"> {
  title?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  ref?: Ref<HTMLDivElement>;
}

/**
 * Top section of a `Panel` supporting structured title/description/actions or custom content.
 */
export function PanelHeader({
  title,
  description,
  actions,
  className,
  children,
  ref,
  ...props
}: PanelHeaderProps) {
  return (
    <div
      ref={ref}
      className={cn(
        "flex items-center justify-between gap-3 border-b border-hairline px-4 py-2.5",
        className,
      )}
      {...props}
    >
      {title !== undefined || description !== undefined ? (
        <div className="min-w-0 flex-1">
          {title !== undefined && (
            <div className="truncate text-[13px] font-medium tracking-tight text-ink">{title}</div>
          )}
          {description !== undefined && (
            <div className="mt-0.5 truncate text-xs text-ink-muted">{description}</div>
          )}
        </div>
      ) : (
        children
      )}
      {actions !== undefined && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </div>
  );
}

export interface PanelBodyProps extends HTMLAttributes<HTMLDivElement> {
  compact?: boolean;
  ref?: Ref<HTMLDivElement>;
}

/**
 * Inner padded body region of a `Panel`.
 */
export function PanelBody({ compact = false, className, ref, ...props }: PanelBodyProps) {
  return <div ref={ref} className={cn(compact ? "p-3" : "p-4", className)} {...props} />;
}
