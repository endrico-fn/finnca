import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from "lucide-react";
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
  const pageSize = Math.max(1, limit);
  const safeOffset = totalCount === 0 ? 0 : Math.min(offset, Math.max(0, totalCount - 1));
  const rangeStart = totalCount === 0 || itemCount === 0 ? 0 : safeOffset + 1;
  const rangeEnd =
    totalCount === 0 || itemCount === 0 ? 0 : Math.min(totalCount, safeOffset + itemCount);
  const pageCount = Math.max(1, Math.ceil(totalCount / pageSize));
  const page = Math.min(pageCount, Math.floor(safeOffset / pageSize) + 1);
  const canPrev = safeOffset > 0;
  const canNext = safeOffset + itemCount < totalCount;

  return (
    <footer
      className={cn(
        "flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-hairline bg-surface px-3.5 py-2 text-label text-ink-muted",
        className,
      )}
    >
      <span aria-live="polite" className="font-mono tabular-nums">
        {totalCount === 0 || itemCount === 0
          ? `Showing 0 of ${totalCount} ${noun}`
          : `Showing ${rangeStart}–${rangeEnd} of ${totalCount} ${noun}`}
      </span>

      <nav aria-label="Pagination" className="flex items-center gap-1.5">
        <Button
          type="button"
          variant="secondary"
          size="xs"
          aria-label="First page"
          disabled={!canPrev || isLoading}
          onClick={() => onPageChange(0)}
        >
          <ChevronsLeft aria-hidden="true" className="h-3 w-3" />
        </Button>
        <Button
          type="button"
          variant="secondary"
          size="xs"
          leftIcon={<ChevronLeft className="h-3 w-3" />}
          disabled={!canPrev || isLoading}
          onClick={() => onPageChange(Math.max(0, safeOffset - pageSize))}
        >
          Previous
        </Button>
        <span aria-live="polite" className="min-w-20 text-center font-mono tabular-nums">
          Page {page} of {pageCount}
        </span>
        <Button
          type="button"
          variant="secondary"
          size="xs"
          rightIcon={<ChevronRight className="h-3 w-3" />}
          disabled={!canNext || isLoading}
          onClick={() => onPageChange(safeOffset + pageSize)}
        >
          Next
        </Button>
        <Button
          type="button"
          variant="secondary"
          size="xs"
          aria-label="Last page"
          disabled={!canNext || isLoading}
          onClick={() => onPageChange((pageCount - 1) * pageSize)}
        >
          <ChevronsRight aria-hidden="true" className="h-3 w-3" />
        </Button>
      </nav>
    </footer>
  );
}
