import { createColumnHelper, tableFeatures } from "@tanstack/react-table";
import { Check, Lock } from "lucide-react";
import { useMemo } from "react";
import { AccountPathDisplay, Badge, type BadgeTone } from "@/components/ui";
import type { JournalStatus, LedgerEntryRow } from "@/lib/bindings";
import { cn } from "@/lib/cn";
import { formatDisplayDate } from "@/lib/dates";
import { formatMinorMoney } from "@/lib/format";

const STATUS_META: Record<JournalStatus, { label: string; tone: BadgeTone; muted?: boolean }> = {
  Draft: { label: "Draft", tone: "warning" },
  Posted: { label: "Posted", tone: "neutral" },
  Reversed: { label: "Reversed", tone: "neutral", muted: true },
};

export const ledgerTableFeatures = tableFeatures({
  columnMeta: {} as { align?: "left" | "right" | "center" },
});

const columnHelper = createColumnHelper<typeof ledgerTableFeatures, LedgerEntryRow>();

export interface UseLedgerTableColumnsArgs {
  allPageSelected: boolean;
  dateFormat: string;
  onToggleSelectAllPage: (checked: boolean) => void;
  onToggleSelectRow: (entryId: string) => void;
  privacyMode: boolean;
  selectedSet: ReadonlySet<string>;
}

export function useLedgerTableColumns({
  allPageSelected,
  dateFormat,
  onToggleSelectAllPage,
  onToggleSelectRow,
  privacyMode,
  selectedSet,
}: UseLedgerTableColumnsArgs) {
  const columns = useMemo(
    () =>
      columnHelper.columns([
        columnHelper.display({
          id: "select",
          meta: { align: "center" },
          header: () => (
            <label className="inline-flex h-6 w-6 cursor-pointer items-center justify-center">
              <input
                type="checkbox"
                aria-label="Select all entries on page"
                checked={allPageSelected}
                onChange={(event) => onToggleSelectAllPage(event.target.checked)}
                className="h-4 w-4 rounded-xs border-hairline-strong bg-canvas accent-accent cursor-pointer"
              />
            </label>
          ),
          cell: (info) => {
            const row = info.row.original;
            const isChecked = selectedSet.has(row.id);
            return (
              <label className="inline-flex h-6 w-6 cursor-pointer items-center justify-center">
                <input
                  type="checkbox"
                  aria-label={`Select entry ${row.description || row.payee || row.entryDate}`}
                  checked={isChecked}
                  onClick={(event) => event.stopPropagation()}
                  onKeyDown={(event) => event.stopPropagation()}
                  onChange={() => onToggleSelectRow(row.id)}
                  className="h-4 w-4 rounded-xs border-hairline-strong bg-canvas accent-accent cursor-pointer"
                />
              </label>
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
                  <p className="mt-0.5 truncate text-label text-ink-muted">{row.payee}</p>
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
              return <span className="font-mono text-label text-ink-muted">—</span>;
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

  return columns;
}
