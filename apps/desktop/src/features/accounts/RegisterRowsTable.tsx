import { ArrowUpRight, Split } from "lucide-react";
import { Fragment } from "react";
import { AccountPathDisplay, Badge } from "@/components/ui";
import type { AccountRegisterRow, ReconcileState } from "@/lib/bindings";
import { cn } from "@/lib/cn";
import { formatDisplayDate } from "@/lib/dates";
import { activateOnEnterOrSpace } from "@/lib/dom";
import { formatMinorMoney } from "@/lib/format";
import { useUiStore } from "@/stores/uiStore";

export type RegisterViewMode = "basic" | "auto-split" | "journal";

const RECONCILE_FLAG: Record<ReconcileState, { code: string; label: string; className: string }> = {
  Uncleared: {
    code: "n",
    label: "Uncleared (click to mark Cleared)",
    className: "border-hairline-strong bg-canvas text-ink-muted hover:border-info hover:text-info",
  },
  Cleared: {
    code: "c",
    label: "Cleared (click to mark Uncleared)",
    className:
      "border-accent-border bg-accent-subtle text-accent hover:border-hairline-strong hover:text-ink",
  },
  Reconciled: {
    code: "y",
    label: "Formally Reconciled",
    className: "border-positive-border bg-positive-subtle text-positive cursor-default",
  },
};

export interface RegisterRowsTableProps {
  rows: readonly AccountRegisterRow[];
  viewMode: RegisterViewMode;
  selectedPostingId: string | null;
  togglingPostingId: string | null;
  privacyMode: boolean;
  onSelectPosting: (postingId: string) => void;
  onInspectEntry: (entryId: string) => void;
  onToggleReconcile: (row: AccountRegisterRow) => void;
}

export function RegisterRowsTable({
  rows,
  viewMode,
  selectedPostingId,
  togglingPostingId,
  privacyMode,
  onSelectPosting,
  onInspectEntry,
  onToggleReconcile,
}: RegisterRowsTableProps) {
  const dateFormat = useUiStore((state) => state.dateFormat);
  return (
    <div className="min-h-0 flex-1 overflow-auto">
      <table className="w-full min-w-[820px] border-collapse text-left text-xs">
        <thead className="sticky top-0 z-[var(--z-sticky)] bg-elevated">
          <tr className="border-b border-hairline font-mono text-caption uppercase tracking-wider text-ink-muted">
            <th className="w-28 px-[var(--space-cell-x)] py-2 font-medium">Date</th>
            <th className="px-[var(--space-cell-x)] py-2 font-medium">Description / Payee</th>
            <th className="w-60 px-[var(--space-cell-x)] py-2 font-medium">Transfer / Counter</th>
            <th className="w-12 px-2 py-2 text-center font-medium">R</th>
            <th className="w-32 px-[var(--space-cell-x)] py-2 text-right font-medium">Debit (+)</th>
            <th className="w-32 px-[var(--space-cell-x)] py-2 text-right font-medium">
              Credit (-)
            </th>
            <th className="w-36 px-[var(--space-cell-x)] py-2 text-right font-medium">Balance</th>
            <th className="w-10 px-2 py-2" />
          </tr>
        </thead>
        <tbody className="divide-y divide-hairline">
          {rows.map((row) => {
            const isSelected = row.postingId === selectedPostingId;
            const showSplits = viewMode === "journal" || (viewMode === "auto-split" && isSelected);
            const flag = RECONCILE_FLAG[row.reconcileState];
            const titleText =
              row.description.trim() || row.payee.trim() || row.memo.trim() || "Journal entry";
            const secondaryText =
              row.payee.trim() && row.payee.trim() !== titleText
                ? row.payee.trim()
                : row.memo.trim() && row.memo.trim() !== titleText
                  ? row.memo.trim()
                  : null;

            return (
              <Fragment key={row.postingId}>
                <tr
                  tabIndex={0}
                  onKeyDown={activateOnEnterOrSpace(() => onSelectPosting(row.postingId))}
                  onClick={() => onSelectPosting(row.postingId)}
                  onDoubleClick={() => onInspectEntry(row.entryId)}
                  className={cn(
                    "cursor-pointer transition-colors duration-micro focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-accent",
                    isSelected ? "bg-active/80" : "hover:bg-hover/60",
                    row.status === "Draft" && "opacity-75",
                  )}
                >
                  <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] font-mono text-label text-ink-secondary tabular-nums">
                    {formatDisplayDate(row.entryDate, dateFormat)}
                  </td>
                  <td className="max-w-[260px] px-[var(--space-cell-x)] py-[var(--space-cell-y)]">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate font-medium text-ink">{titleText}</span>
                      {row.status !== "Posted" && (
                        <Badge tone={row.status === "Draft" ? "warning" : "neutral"} size="xs">
                          {row.status}
                        </Badge>
                      )}
                    </div>
                    {secondaryText && (
                      <div className="truncate text-label text-ink-muted">{secondaryText}</div>
                    )}
                  </td>
                  <td className="max-w-[240px] px-[var(--space-cell-x)] py-[var(--space-cell-y)]">
                    {row.isSplit ? (
                      <span className="inline-flex items-center gap-1 font-mono text-label text-accent">
                        <Split aria-hidden="true" className="h-3 w-3 shrink-0" />
                        <span>{row.counterAccountPath ?? "Split"}</span>
                      </span>
                    ) : row.counterAccountPath ? (
                      <AccountPathDisplay path={row.counterAccountPath} compact />
                    ) : (
                      <span className="font-mono text-ink-muted">—</span>
                    )}
                  </td>
                  <td className="px-2 py-2 text-center">
                    <button
                      type="button"
                      aria-label={`Reconcile state ${row.reconcileState}`}
                      disabled={
                        row.reconcileState === "Reconciled" ||
                        row.status === "Draft" ||
                        togglingPostingId === row.postingId
                      }
                      onClick={(event) => {
                        event.stopPropagation();
                        onToggleReconcile(row);
                      }}
                      className={cn(
                        "inline-flex h-5 w-5 cursor-pointer items-center justify-center rounded-xs border font-mono text-caption font-semibold uppercase transition-colors disabled:cursor-default",
                        flag.className,
                      )}
                    >
                      {flag.code}
                    </button>
                  </td>
                  <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right font-mono text-positive tabular-nums">
                    {row.amountMinor > 0
                      ? formatMinorMoney(row.amountMinor, row.exponent, row.symbol, {
                          privacyBlur: privacyMode,
                        })
                      : "—"}
                  </td>
                  <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right font-mono text-negative tabular-nums">
                    {row.amountMinor < 0
                      ? formatMinorMoney(-row.amountMinor, row.exponent, row.symbol, {
                          privacyBlur: privacyMode,
                        })
                      : "—"}
                  </td>
                  <td
                    className={cn(
                      "px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right font-mono font-semibold tabular-nums",
                      row.runningBalanceMinor < 0 ? "text-negative" : "text-ink",
                    )}
                  >
                    {formatMinorMoney(row.runningBalanceMinor, row.exponent, row.symbol, {
                      privacyBlur: privacyMode,
                    })}
                  </td>
                  <td className="px-2 py-2 text-right">
                    <button
                      type="button"
                      aria-label="Inspect journal entry"
                      onClick={(event) => {
                        event.stopPropagation();
                        onInspectEntry(row.entryId);
                      }}
                      className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-xs text-ink-muted transition-colors hover:bg-hover hover:text-accent"
                    >
                      <ArrowUpRight aria-hidden="true" className="h-3.5 w-3.5" />
                    </button>
                  </td>
                </tr>

                {showSplits && row.splits.length > 0 && (
                  <tr className="bg-canvas/60">
                    <td colSpan={8} className="px-6 py-2">
                      <div className="space-y-1 border-l border-accent-border pl-3">
                        {row.splits.map((split) => (
                          <div
                            key={split.postingId}
                            className="grid grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_120px_120px] items-center gap-3 font-mono text-label"
                          >
                            <div className="flex min-w-0 items-center gap-1.5">
                              <AccountPathDisplay
                                path={split.accountPath}
                                compact
                                className="min-w-0"
                              />
                              {split.isSystemAccount && (
                                <Badge tone="info" mono size="xs">
                                  FX
                                </Badge>
                              )}
                            </div>
                            <span className="truncate font-sans text-label text-ink-muted">
                              {split.memo || "—"}
                            </span>
                            <span className="text-right text-positive tabular-nums">
                              {split.amountMinor > 0
                                ? formatMinorMoney(
                                    split.amountMinor,
                                    split.exponent,
                                    split.symbol,
                                    { privacyBlur: privacyMode },
                                  )
                                : ""}
                            </span>
                            <span className="text-right text-negative tabular-nums">
                              {split.amountMinor < 0
                                ? formatMinorMoney(
                                    -split.amountMinor,
                                    split.exponent,
                                    split.symbol,
                                    { privacyBlur: privacyMode },
                                  )
                                : ""}
                            </span>
                          </div>
                        ))}
                      </div>
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
