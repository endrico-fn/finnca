import { createColumnHelper, tableFeatures, useTable } from "@tanstack/react-table";
import {
  measureElement as defaultMeasureElement,
  observeElementRect as defaultObserveElementRect,
  useVirtualizer,
} from "@tanstack/react-virtual";
import { BookOpen, Check, ChevronLeft, ChevronRight, Lock } from "lucide-react";
import { type KeyboardEvent, useMemo, useRef } from "react";
import { AccountPathDisplay, Badge, type BadgeTone, Button, Panel } from "@/components/ui";
import type { JournalStatus, LedgerEntryRow } from "@/lib/bindings";
import { cn } from "@/lib/cn";
import { formatMinorMoney } from "@/lib/format";
import { useUiStore } from "@/stores/uiStore";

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
  isBulkMutating: boolean;
  onSelectEntry: (entryId: string) => void;
  onPageChange: (nextOffset: number) => void;
  hasActiveFilters: boolean;
  onResetFilters: () => void;
}

const GRID_COLUMNS =
  "36px 96px minmax(180px, 1.8fr) minmax(210px, 2.2fr) minmax(110px, 1fr) 152px 132px";
const FALLBACK_VIEWPORT_RECT = { width: 960, height: 520 };

const STATUS_META: Record<JournalStatus, { label: string; tone: BadgeTone; muted?: boolean }> = {
  Draft: { label: "Draft", tone: "warning" },
  Posted: { label: "Posted", tone: "neutral" },
  Reversed: { label: "Reversed", tone: "neutral", muted: true },
};

const ledgerTableFeatures = tableFeatures({
  columnMeta: {} as { align?: "left" | "right" | "center" },
});

const columnHelper = createColumnHelper<typeof ledgerTableFeatures, LedgerEntryRow>();

/**
 * High-density virtualized double-entry ledger table using TanStack Table v9,
 * TanStack Virtual v3, multi-row clearing actions, keyboard navigation, and
 * Privacy Mode masking.
 */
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
  isBulkMutating,
  onSelectEntry,
  onPageChange,
  hasActiveFilters,
  onResetFilters,
}: LedgerTableProps) {
  const privacyMode = useUiStore((state) => state.privacyMode);
  const scrollContainerRef = useRef<HTMLDivElement>(null);

  const selectedSet = useMemo(() => new Set(selectedEntryIds), [selectedEntryIds]);
  const allPageSelected = items.length > 0 && items.every((entry) => selectedSet.has(entry.id));

  const columns = useMemo(
    () =>
      columnHelper.columns([
        columnHelper.display({
          id: "select",
          meta: { align: "center" },
          header: () => (
            <input
              type="checkbox"
              aria-label="Select all entries on page"
              checked={allPageSelected}
              onChange={(event) => onToggleSelectAllPage(event.target.checked)}
              className="h-3.5 w-3.5 rounded-xs border-hairline-strong bg-canvas accent-accent cursor-pointer"
            />
          ),
          cell: (info) => {
            const row = info.row.original;
            const isChecked = selectedSet.has(row.id);
            return (
              <div className="flex items-center justify-center">
                <input
                  type="checkbox"
                  aria-label={`Select entry ${row.description || row.payee || row.entryDate}`}
                  checked={isChecked}
                  onClick={(event) => event.stopPropagation()}
                  onKeyDown={(event) => event.stopPropagation()}
                  onChange={() => onToggleSelectRow(row.id)}
                  className="h-3.5 w-3.5 rounded-xs border-hairline-strong bg-canvas accent-accent cursor-pointer"
                />
              </div>
            );
          },
        }),
        columnHelper.accessor((row) => row.entryDate, {
          id: "entryDate",
          header: "Date",
          cell: (info) => (
            <span className="font-mono text-xs text-ink-secondary tabular-nums">
              {info.getValue()}
            </span>
          ),
        }),
        columnHelper.accessor((row) => row.description, {
          id: "description",
          header: "Description / Payee",
          cell: (info) => {
            const row = info.row.original;
            const primaryLabel = row.description.trim() || row.payee.trim() || "Untitled entry";
            const showPayeeSubline =
              row.payee.trim().length > 0 && row.payee.trim() !== primaryLabel;

            return (
              <div className="min-w-0">
                <div className="flex min-w-0 items-center gap-1.5">
                  <span
                    className={cn(
                      "truncate text-xs font-medium text-ink",
                      row.status === "Reversed" && "opacity-70",
                    )}
                  >
                    {primaryLabel}
                  </span>
                  {row.entryMode === "Split" && (
                    <Badge tone="neutral" mono size="xs" className="shrink-0">
                      SPLIT
                    </Badge>
                  )}
                </div>
                {showPayeeSubline && (
                  <p className="mt-0.5 truncate text-[11px] text-ink-muted">{row.payee}</p>
                )}
              </div>
            );
          },
        }),
        columnHelper.accessor((row) => row.accountPaths.join(" "), {
          id: "accountPaths",
          header: "Account Path(s)",
          cell: (info) => {
            const row = info.row.original;
            const visiblePaths = row.accountPaths.slice(0, 2);
            const remainingCount = Math.max(0, row.accountPaths.length - visiblePaths.length);

            return (
              <div className="flex min-w-0 flex-wrap items-center gap-1">
                {visiblePaths.map((path) => (
                  <span
                    key={path}
                    className="inline-flex max-w-full items-center rounded-xs border border-hairline bg-canvas px-1.5 py-0.5"
                  >
                    <AccountPathDisplay path={path} compact className="max-w-[180px]" />
                  </span>
                ))}
                {remainingCount > 0 && (
                  <Badge tone="neutral" mono size="xs">
                    +{remainingCount}
                  </Badge>
                )}
                {row.isMultiCurrency && (
                  <Badge tone="info" mono size="xs">
                    FX
                  </Badge>
                )}
              </div>
            );
          },
        }),
        columnHelper.accessor((row) => row.tags.map((tag) => tag.name).join(","), {
          id: "tags",
          header: "Tags",
          cell: (info) => {
            const tags = info.row.original.tags;
            if (tags.length === 0) {
              return <span className="font-mono text-[11px] text-ink-subtle">—</span>;
            }
            return (
              <div className="flex flex-wrap items-center gap-1">
                {tags.slice(0, 2).map((tag) => (
                  <Badge key={tag.id} tone="neutral" mono size="xs">
                    #{tag.name}
                  </Badge>
                ))}
                {tags.length > 2 && (
                  <Badge tone="neutral" mono size="xs">
                    +{tags.length - 2}
                  </Badge>
                )}
              </div>
            );
          },
        }),
        columnHelper.accessor((row) => row.status, {
          id: "status",
          header: "Status",
          cell: (info) => {
            const row = info.row.original;
            const statusMeta = STATUS_META[row.status];

            return (
              <div className="flex flex-wrap items-center gap-1">
                <Badge
                  tone={statusMeta.tone}
                  size="xs"
                  className={statusMeta.muted ? "opacity-60" : undefined}
                >
                  {statusMeta.label}
                </Badge>
                {row.hasReconciledPostings ? (
                  <Badge tone="positive" size="xs">
                    <Lock aria-hidden="true" className="h-2.5 w-2.5" />
                    <Check aria-hidden="true" className="h-2.5 w-2.5" />
                    <span>Reconciled</span>
                  </Badge>
                ) : row.hasClearedPostings ? (
                  <Badge tone="accent" size="xs">
                    Cleared
                  </Badge>
                ) : null}
              </div>
            );
          },
        }),
        columnHelper.accessor((row) => row.primaryAmountMinor, {
          id: "amount",
          header: "Amount",
          meta: { align: "right" },
          cell: (info) => {
            const row = info.row.original;
            const formatted = formatMinorMoney(
              row.primaryAmountMinor,
              row.primaryExponent,
              row.primarySymbol,
              { showSign: true, privacyBlur: privacyMode },
            );

            return (
              <div className="text-right">
                <span
                  className={cn(
                    "font-mono text-xs font-medium tabular-nums",
                    privacyMode
                      ? "text-ink-muted"
                      : row.primaryAmountMinor > 0
                        ? "text-positive"
                        : row.primaryAmountMinor < 0
                          ? "text-negative"
                          : "text-ink",
                    !privacyMode && row.status === "Reversed" && "line-through opacity-70",
                  )}
                >
                  {formatted}
                </span>
              </div>
            );
          },
        }),
      ]),
    [allPageSelected, onToggleSelectAllPage, onToggleSelectRow, privacyMode, selectedSet],
  );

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
      return 48 + (hasSubline ? 14 : 0);
    },
    overscan: 8,
  });

  const virtualItems = rowVirtualizer.getVirtualItems();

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
  const rangeStart = totalCount === 0 || items.length === 0 ? 0 : effectiveOffset + 1;
  const rangeEnd = items.length === 0 ? 0 : Math.min(effectiveOffset + items.length, totalCount);
  const canPrev = effectiveOffset > 0;
  const canNext = items.length > 0 && effectiveOffset + items.length < totalCount;

  return (
    <Panel className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
      {isError ? (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 bg-negative-subtle px-4 py-3 text-xs text-negative"
        >
          <span>{errorMessage || "Failed to load ledger entries."}</span>
          <Button size="xs" variant="secondary" onClick={onRetry}>
            Retry
          </Button>
        </div>
      ) : isLoading ? (
        <div className="flex min-h-[240px] flex-1 items-center justify-center px-4 py-12 text-center font-mono text-xs text-ink-muted">
          Loading double-entry journal...
        </div>
      ) : items.length === 0 ? (
        <div className="flex min-h-[240px] flex-1 flex-col items-center justify-center px-6 py-12 text-center">
          <BookOpen
            aria-hidden="true"
            className="mb-2.5 h-5 w-5 text-ink-muted"
            strokeWidth={1.5}
          />
          <p className="text-xs font-medium text-ink">
            {hasActiveFilters
              ? "No entries match the active filters"
              : "No journal entries recorded"}
          </p>
          <p className="mt-1 max-w-sm text-[11px] text-ink-muted">
            {hasActiveFilters
              ? "Try resetting your search terms, date bounds, or path prefix filter."
              : "Press N or click + New Entry to capture your first double-entry journal posting."}
          </p>
          {hasActiveFilters && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="mt-4"
              onClick={onResetFilters}
            >
              Reset Filters
            </Button>
          )}
        </div>
      ) : (
        <div ref={scrollContainerRef} className="min-h-[240px] flex-1 overflow-auto">
          <table className="grid w-full min-w-[900px] border-collapse text-left">
            <thead className="sticky top-0 z-10 grid border-b border-hairline bg-elevated">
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
                          "px-2.5 py-2 font-mono text-[10px] font-medium uppercase tracking-wider text-ink-muted select-none",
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
                    aria-selected={isActive || isSelected}
                    onClick={() => onSelectEntry(row.original.id)}
                    onKeyDown={(event) =>
                      handleRowKeyDown(event, virtualRow.index, row.original.id)
                    }
                    className={cn(
                      "absolute top-0 left-0 grid w-full items-center border-b border-hairline transition-colors duration-75 cursor-pointer",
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
                            "min-w-0 px-2.5 py-2",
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

      {selectedEntryIds.length > 0 && (
        <section
          aria-label="Bulk ledger actions"
          className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-accent-border bg-elevated px-3.5 py-2"
        >
          <div className="flex items-center gap-2">
            <Badge tone="accent" mono size="xs">
              {selectedEntryIds.length} selected
            </Badge>
            <span className="text-[11px] text-ink-muted">
              Update statement clearing state on non-reconciled postings
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              variant="secondary"
              size="xs"
              loading={isBulkMutating}
              onClick={() => void onBulkReconcile("Cleared")}
            >
              Mark Cleared
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="xs"
              loading={isBulkMutating}
              onClick={() => void onBulkReconcile("Uncleared")}
            >
              Mark Uncleared
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={isBulkMutating}
              onClick={onClearSelection}
            >
              Clear Selection
            </Button>
          </div>
        </section>
      )}

      <footer className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-hairline bg-surface px-3.5 py-2 text-[11px] text-ink-muted">
        <span className="font-mono tabular-nums">
          {totalCount === 0 || items.length === 0
            ? `Showing 0 of ${totalCount} entries`
            : `Showing ${rangeStart}–${rangeEnd} of ${totalCount} entries`}
        </span>

        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            variant="secondary"
            size="xs"
            leftIcon={<ChevronLeft className="h-3 w-3" />}
            disabled={!canPrev || isLoading}
            onClick={() => onPageChange(Math.max(0, effectiveOffset - limit))}
          >
            Previous
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="xs"
            rightIcon={<ChevronRight className="h-3 w-3" />}
            disabled={!canNext || isLoading}
            onClick={() => onPageChange(effectiveOffset + limit)}
          >
            Next
          </Button>
        </div>
      </footer>
    </Panel>
  );
}
