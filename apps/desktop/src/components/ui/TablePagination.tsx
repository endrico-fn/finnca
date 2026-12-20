import { ChevronLeft, ChevronRight } from "lucide-react";
import { cn } from "@/lib/cn";
import { Button } from "./Button";

export interface TablePaginationProps {
  totalCount: number;
  limit: number;
  offset: number;
  itemCount: number;
  noun?: string;
  isLoading?: boolean;
  onPageChange: (nextOffset: number) => void;
  className?: string;
}

export function TablePagination({
  totalCount,
  limit,
  offset,
  itemCount,
  noun = "entries",
  isLoading = false,
  onPageChange,
  className,
}: TablePaginationProps) {
  const safeOffset = totalCount === 0 ? 0 : Math.min(offset, Math.max(0, totalCount - 1));
  const rangeStart = totalCount === 0 || itemCount === 0 ? 0 : safeOffset + 1;
  const rangeEnd =
    totalCount === 0 || itemCount === 0 ? 0 : Math.min(totalCount, safeOffset + itemCount);
  const canPrev = safeOffset > 0;
  const canNext = safeOffset + itemCount < totalCount;

  return (
    <footer
      className={cn(
        "flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-hairline bg-surface px-3.5 py-2 text-[11px] text-ink-muted",
        className,
      )}
    >
      <span className="font-mono tabular-nums">
        {totalCount === 0 || itemCount === 0
          ? `Showing 0 of ${totalCount} ${noun}`
          : `Showing ${rangeStart}–${rangeEnd} of ${totalCount} ${noun}`}
      </span>

      <div className="flex items-center gap-1.5">
        <Button
          type="button"
          variant="secondary"
          size="xs"
          leftIcon={<ChevronLeft className="h-3 w-3" />}
          disabled={!canPrev || isLoading}
          onClick={() => onPageChange(Math.max(0, safeOffset - limit))}
        >
          Previous
        </Button>
        <Button
          type="button"
          variant="secondary"
          size="xs"
          rightIcon={<ChevronRight className="h-3 w-3" />}
          disabled={!canNext || isLoading}
          onClick={() => onPageChange(safeOffset + limit)}
        >
          Next
        </Button>
      </div>
    </footer>
  );
}
