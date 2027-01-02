import { useTable } from "@tanstack/react-table";
import {
  measureElement as defaultMeasureElement,
  observeElementRect as defaultObserveElementRect,
  useVirtualizer,
} from "@tanstack/react-virtual";
import { BookOpen } from "lucide-react";
import { type KeyboardEvent, useEffect, useMemo, useRef } from "react";
import {
  AlertBanner,
  Button,
  EmptyState,
  LoadingState,
  Panel,
  TablePagination,
} from "@/components/ui";
import type { LedgerEntryRow, TagItem } from "@/lib/bindings";
import { cn } from "@/lib/cn";
import { useUiStore } from "@/stores/uiStore";
import { LedgerBulkActionBar } from "./LedgerBulkActionBar";
import { ledgerTableFeatures, useLedgerTableColumns } from "./ledgerTableColumns";

export interface LedgerTableProps {
  items: readonly LedgerEntryRow[];
  totalCount: number;
  limit: number;
  offset: number;
  isLoading: boolean;
  isError: boolean;
  errorMessage?: string;
  onRetry: () => void;
  activeEntryId: string | null;
  selectedEntryIds: readonly string[];
  onToggleSelectRow: (entryId: string) => void;
  onToggleSelectAllPage: (checked: boolean) => void;
  onClearSelection: () => void;
  onBulkReconcile: (targetState: "Cleared" | "Uncleared") => Promise<void>;
  onBulkPostDrafts?: () => Promise<void>;
  onBulkTagEntries?: (tagNames: string[], replaceExisting: boolean) => Promise<void>;
  tagSuggestions?: readonly TagItem[];
  isBulkMutating: boolean;
  onSelectEntry: (entryId: string) => void;
  onPageChange: (nextOffset: number) => void;
  hasActiveFilters: boolean;
  onResetFilters: () => void;
}

const GRID_COLUMNS =
  "36px 104px minmax(180px, 1.8fr) minmax(210px, 2.2fr) minmax(110px, 1fr) 152px 132px";
const FALLBACK_VIEWPORT_RECT = { width: 960, height: 520 };

export function LedgerTable({
  items,
  totalCount,
  limit,
  offset,
  isLoading,
  isError,
  errorMessage,
  onRetry,
  activeEntryId,
  selectedEntryIds,
  onToggleSelectRow,
  onToggleSelectAllPage,
  onClearSelection,
  onBulkReconcile,
  onBulkPostDrafts,
  onBulkTagEntries,
  tagSuggestions = [],
  isBulkMutating,
  onSelectEntry,
  onPageChange,
  hasActiveFilters,
  onResetFilters,
}: LedgerTableProps) {
  const privacyMode = useUiStore((state) => state.privacyMode);
  const dateFormat = useUiStore((state) => state.dateFormat);
  const density = useUiStore((state) => state.density);
  const scrollContainerRef = useRef<HTMLDivElement>(null);

  const selectedSet = useMemo(() => new Set(selectedEntryIds), [selectedEntryIds]);
  const selectedDraftCount = useMemo(
    () => items.filter((item) => selectedSet.has(item.id) && item.status === "Draft").length,
    [items, selectedSet],
  );
  const allPageSelected = items.length > 0 && items.every((entry) => selectedSet.has(entry.id));

  const columns = useLedgerTableColumns({
    allPageSelected,
    dateFormat,
    onToggleSelectAllPage,
    onToggleSelectRow,
    privacyMode,
    selectedSet,
  });

  const table = useTable({
    features: ledgerTableFeatures,
    data: items as LedgerEntryRow[],
    columns,
    getRowId: (row) => row.id,
  });

  const rows = table.getRowModel().rows;

  const rowVirtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollContainerRef.current,
    initialRect: FALLBACK_VIEWPORT_RECT,
    observeElementRect: (instance, cb) =>
      defaultObserveElementRect(instance, (rect) => {
        cb(rect.height > 0 || rect.width > 0 ? rect : FALLBACK_VIEWPORT_RECT);
      }),
    measureElement: (element, entry, instance) => {
      const measured = defaultMeasureElement(element, entry, instance);
      if (measured > 0) {
        return measured;
      }
      const index = instance.indexFromElement(element);
      return index >= 0 ? instance.options.estimateSize(index) : 52;
    },
    getItemKey: (index) => rows[index]?.id ?? index,
    estimateSize: (index) => {
      const entry = rows[index]?.original;
      if (!entry) {
        return 52;
      }
      const hasSubline =
        entry.payee.trim().length > 0 && entry.payee.trim() !== entry.description.trim();
      const extraPadding = density === "Comfortable" ? 6 : 0;
      return 48 + extraPadding + (hasSubline ? 14 : 0);
    },
    overscan: 8,
  });

  const virtualItems = rowVirtualizer.getVirtualItems();

  useEffect(() => {
    void density;
    rowVirtualizer.measure();
  }, [density, rowVirtualizer]);

  useEffect(() => {
    void offset;
    scrollContainerRef.current?.scrollTo?.({ top: 0 });
  }, [offset]);

  const handleRowKeyDown = (
    event: KeyboardEvent<HTMLTableRowElement>,
    rowIndex: number,
    id: string,
  ) => {
    if (event.target !== event.currentTarget) {
      return;
    }

    if (event.key === "Enter") {
      event.preventDefault();
      onSelectEntry(id);
      return;
    }

    if (event.key === "ArrowDown") {
      const nextIndex = Math.min(rows.length - 1, rowIndex + 1);
      if (nextIndex !== rowIndex) {
        event.preventDefault();
        rowVirtualizer.scrollToIndex(nextIndex);
        const nextRow = scrollContainerRef.current?.querySelector<HTMLElement>(
          `tr[data-index="${nextIndex}"]`,
        );
        nextRow?.focus();
      }
      return;
    }

    if (event.key === "ArrowUp") {
      const prevIndex = Math.max(0, rowIndex - 1);
      if (prevIndex !== rowIndex) {
        event.preventDefault();
        rowVirtualizer.scrollToIndex(prevIndex);
        const prevRow = scrollContainerRef.current?.querySelector<HTMLElement>(
          `tr[data-index="${prevIndex}"]`,
        );
        prevRow?.focus();
      }
    }
  };

  const effectiveOffset =
    totalCount > 0 && offset >= totalCount
      ? Math.floor((totalCount - 1) / Math.max(1, limit)) * Math.max(1, limit)
      : offset;
  return (
    <Panel className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
      {isError ? (
        <AlertBanner tone="negative" borderless onRetry={onRetry}>
          {errorMessage || "Failed to load ledger entries."}
        </AlertBanner>
      ) : isLoading ? (
        <LoadingState label="Loading double-entry journal..." />
      ) : items.length === 0 ? (
        <EmptyState
          icon={<BookOpen aria-hidden="true" className="h-5 w-5" strokeWidth={1.5} />}
          title={
            hasActiveFilters ? "No entries match the active filters" : "No journal entries recorded"
          }
          description={
            hasActiveFilters
              ? "Try resetting your search terms, date bounds, or path prefix filter."
              : "Press N or click + New Entry to capture your first double-entry journal posting."
          }
          action={
            hasActiveFilters ? (
              <Button type="button" variant="secondary" size="sm" onClick={onResetFilters}>
                Reset Filters
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div ref={scrollContainerRef} className="min-h-[240px] flex-1 overflow-auto">
          <table className="grid w-full min-w-[900px] border-collapse text-left">
            <caption className="sr-only">Journal entries</caption>
            <thead className="sticky top-0 z-[var(--z-sticky)] grid border-b border-hairline bg-elevated">
              {table.getHeaderGroups().map((headerGroup) => (
                <tr
                  key={headerGroup.id}
                  className="grid items-center"
                  style={{ gridTemplateColumns: GRID_COLUMNS }}
                >
                  {headerGroup.headers.map((header) => {
                    const align = header.column.columnDef.meta?.align;
                    return (
                      <th
                        key={header.id}
                        className={cn(
                          "px-[var(--space-cell-x)] py-2 font-mono text-caption font-medium uppercase tracking-wider text-ink-muted select-none",
                          align === "right" && "text-right",
                          align === "center" && "text-center",
                        )}
                      >
                        {header.isPlaceholder ? null : <table.FlexRender header={header} />}
                      </th>
                    );
                  })}
                </tr>
              ))}
            </thead>

            <tbody
              className="relative grid"
              style={{ height: `${rowVirtualizer.getTotalSize()}px` }}
            >
              {virtualItems.map((virtualRow) => {
                const row = rows[virtualRow.index];
                if (!row) {
                  return null;
                }
                const isActive = row.original.id === activeEntryId;
                const isSelected = selectedSet.has(row.original.id);

                return (
                  <tr
                    key={row.id}
                    data-index={virtualRow.index}
                    ref={rowVirtualizer.measureElement}
                    tabIndex={0}
                    aria-current={isActive ? "true" : undefined}
                    data-selected={isSelected || undefined}
                    onClick={() => onSelectEntry(row.original.id)}
                    onKeyDown={(event) =>
                      handleRowKeyDown(event, virtualRow.index, row.original.id)
                    }
                    className={cn(
                      "absolute top-0 left-0 grid w-full items-center border-b border-hairline transition-colors duration-micro cursor-pointer",
                      "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-accent",
                      isActive
                        ? "bg-active"
                        : isSelected
                          ? "bg-accent-subtle"
                          : "hover:bg-hover/60",
                    )}
                    style={{
                      gridTemplateColumns: GRID_COLUMNS,
                      transform: `translateY(${virtualRow.start}px)`,
                    }}
                  >
                    {row.getAllCells().map((cell) => {
                      const align = cell.column.columnDef.meta?.align;
                      return (
                        <td
                          key={cell.id}
                          className={cn(
                            "min-w-0 px-[var(--space-cell-x)] py-[var(--space-cell-y)]",
                            align === "right" && "text-right",
                            align === "center" && "text-center",
                          )}
                        >
                          <table.FlexRender cell={cell} />
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <LedgerBulkActionBar
        selectedCount={selectedEntryIds.length}
        selectedDraftCount={selectedDraftCount}
        isBulkMutating={isBulkMutating}
        tagSuggestions={tagSuggestions}
        onClearSelection={onClearSelection}
        onBulkReconcile={onBulkReconcile}
        onBulkPostDrafts={onBulkPostDrafts}
        onBulkTagEntries={onBulkTagEntries}
      />

      <TablePagination
        totalCount={totalCount}
        limit={limit}
        offset={effectiveOffset}
        itemCount={items.length}
        noun="entries"
        isLoading={isLoading}
        onPageChange={onPageChange}
      />
    </Panel>
  );
}
