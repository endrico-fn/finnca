import { cn } from "@/lib/cn";
import { splitAccountPath } from "@/lib/format";
import { Tooltip, TooltipContent, TooltipTrigger } from "./Tooltip";

export interface AccountPathDisplayProps {
  path: string;
  className?: string;
  showRootBadge?: boolean;
  compact?: boolean;
}

export function AccountPathDisplay({
  path,
  className,
  showRootBadge = false,
  compact = false,
}: AccountPathDisplayProps) {
  const { root, middle, leaf } = splitAccountPath(path);
  const slashMargin = compact ? "mx-0.5" : "mx-1";
  const middleItems = middle.map((segment, idx) => ({
    segment,
    key: `${root}:${middle.slice(0, idx + 1).join(":")}`,
  }));

  if (!root && !leaf) {
    return (
      <span
        className={cn("font-mono text-ink-muted", compact ? "text-label" : "text-xs", className)}
      >
        —
      </span>
    );
  }

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          role="note"
          aria-label={path}
          className={cn(
            "inline-flex min-w-0 max-w-full items-baseline font-mono leading-snug",
            compact ? "text-label" : "text-xs",
            className,
          )}
        >
          {showRootBadge && (
            <span
              className={cn(
                "shrink-0 self-center rounded-xs border border-hairline-strong bg-elevated font-medium leading-none text-ink-secondary",
                compact ? "mr-1 px-1 py-0.5 text-micro" : "mr-1.5 px-1.5 py-0.5 text-caption",
              )}
            >
              {root}
            </span>
          )}

          {(leaf || !showRootBadge) && (
            <span className="min-w-0 truncate">
              {!showRootBadge && (
                <span className={leaf ? "text-ink-muted" : "font-medium text-ink"}>{root}</span>
              )}
              {leaf && (
                <>
                  {!showRootBadge && (
                    <span aria-hidden="true" className={cn("text-ink-subtle", slashMargin)}>
                      /
                    </span>
                  )}
                  {middleItems.map((item) => (
                    <span key={item.key}>
                      <span className="text-ink-secondary">{item.segment}</span>
                      <span aria-hidden="true" className={cn("text-ink-subtle", slashMargin)}>
                        /
                      </span>
                    </span>
                  ))}
                  <span className="font-medium text-ink">{leaf}</span>
                </>
              )}
            </span>
          )}
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-[420px] break-all">{path}</TooltipContent>
    </Tooltip>
  );
}
