import { createColumnHelper, tableFeatures, useTable } from "@tanstack/react-table";
import {
  measureElement as defaultMeasureElement,
  observeElementRect as defaultObserveElementRect,
  useVirtualizer,
} from "@tanstack/react-virtual";
import { BookOpen, Check, Lock, Tags } from "lucide-react";
import { type KeyboardEvent, useMemo, useRef, useState } from "react";
import {
  AccountPathDisplay,
  AlertBanner,
  Badge,
  type BadgeTone,
  Button,
  EmptyState,
  LoadingState,
  Panel,
  TablePagination,
  TagInput,
} from "@/components/ui";
import type { JournalStatus, LedgerEntryRow, TagItem } from "@/lib/bindings";
import { cn } from "@/lib/cn";
import { formatDisplayDate } from "@/lib/dates";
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

const STATUS_META: Record<JournalStatus, { label: string; tone: BadgeTone; muted?: boolean }> = {
  Draft: { label: "Draft", tone: "warning" },
  Posted: { label: "Posted", tone: "neutral" },
  Reversed: { label: "Reversed", tone: "neutral", muted: true },
};

const ledgerTableFeatures = tableFeatures({
  columnMeta: {} as { align?: "left" | "right" | "center" },
});

const columnHelper = createColumnHelper<typeof ledgerTableFeatures, LedgerEntryRow>();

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
  const [bulkTagOpen, setBulkTagOpen] = useState(false);
  const [bulkTags, setBulkTags] = useState<string[]>([]);
  const [replaceBulkTags, setReplaceBulkTags] = useState(false);

  const selectedSet = useMemo(() => new Set(selectedEntryIds), [selectedEntryIds]);
  const selectedDraftCount = useMemo(
    () => items.filter((item) => selectedSet.has(item.id) && item.status === "Draft").length,
    [items, selectedSet],
  );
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
              {formatDisplayDate(info.getValue(), dateFormat)}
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
    [
      allPageSelected,
      dateFormat,
      onToggleSelectAllPage,
      onToggleSelectRow,
      privacyMode,
      selectedSet,
    ],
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
      const extraPadding = density === "Comfortable" ? 6 : 0;
      return 48 + extraPadding + (hasSubline ? 14 : 0);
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

      {selectedEntryIds.length > 0 && (
        <section
          aria-label="Bulk ledger actions"
          className="flex shrink-0 flex-col gap-2 border-t border-accent-border bg-elevated px-3.5 py-2"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Badge tone="accent" mono size="xs">
                {selectedEntryIds.length} selected
              </Badge>
              <span className="text-[11px] text-ink-muted">
                Bulk-post drafts, apply tags, or update statement clearing state
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {selectedDraftCount > 0 && onBulkPostDrafts && (
                <Button
                  type="button"
                  variant="primary"
                  size="xs"
                  loading={isBulkMutating}
                  onClick={() => void onBulkPostDrafts()}
                >
                  Post Drafts ({selectedDraftCount})
                </Button>
              )}
              {onBulkTagEntries && (
                <Button
                  type="button"
                  variant={bulkTagOpen ? "primary" : "secondary"}
                  size="xs"
                  leftIcon={<Tags className="h-3 w-3" />}
                  disabled={isBulkMutating}
                  onClick={() => setBulkTagOpen((prev) => !prev)}
                >
                  Tag Selected
                </Button>
              )}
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
                onClick={() => {
                  setBulkTagOpen(false);
                  setBulkTags([]);
                  onClearSelection();
                }}
              >
                Clear Selection
              </Button>
            </div>
          </div>

          {bulkTagOpen && onBulkTagEntries && (
            <div className="flex flex-wrap items-center gap-2 border-t border-hairline pt-2">
              <div className="min-w-[220px] flex-1">
                <TagInput
                  id="bulk-ledger-tags"
                  ariaLabel="Bulk entry tags"
                  value={bulkTags}
                  onChange={setBulkTags}
                  suggestions={tagSuggestions}
                  placeholder="Add #tags to apply..."
                  disabled={isBulkMutating}
                />
              </div>
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-ink-secondary">
                <input
                  type="checkbox"
                  checked={replaceBulkTags}
                  onChange={(event) => setReplaceBulkTags(event.target.checked)}
                  disabled={isBulkMutating}
                  className="h-3.5 w-3.5 rounded-xs border-hairline-strong bg-surface accent-accent"
                />
                <span>Replace existing</span>
              </label>
              <Button
                type="button"
                variant="primary"
                size="xs"
                disabled={bulkTags.length === 0 && !replaceBulkTags}
                loading={isBulkMutating}
                onClick={async () => {
                  await onBulkTagEntries(bulkTags, replaceBulkTags);
                  setBulkTags([]);
                  setBulkTagOpen(false);
                }}
              >
                Apply Tags
              </Button>
            </div>
          )}
        </section>
      )}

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
