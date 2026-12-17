import { CheckCircle2, Search, XCircle } from "lucide-react";
import { useMemo, useState } from "react";
import { AccountPathDisplay, Badge, Input, Panel, PanelHeader } from "@/components/ui";
import { getAccountTypeMeta } from "@/features/accounts/accountMeta";
import type { AccountType, TrialBalanceReport } from "@/lib/bindings";
import { cn } from "@/lib/cn";
import { formatMinorMoney } from "@/lib/format";
import { ReportErrorAlert, ReportLoadingState } from "./ReportPrimitives";

export interface TrialBalanceTabProps {
  report?: TrialBalanceReport;
  isLoading: boolean;
  isError: boolean;
  errorMessage?: string;
  onRetry: () => void;
  privacyMode: boolean;
  onDrilldownPath: (accountPath: string) => void;
}

type TrialTypeFilter = "ALL" | AccountType;

const TYPE_FILTER_OPTIONS: ReadonlyArray<{ value: TrialTypeFilter; label: string }> = [
  { value: "ALL", label: "All" },
  { value: "Asset", label: "Asset" },
  { value: "Liability", label: "Liability" },
  { value: "Equity", label: "Equity" },
  { value: "Income", label: "Income" },
  { value: "Expense", label: "Expense" },
  { value: "Trading", label: "Trading" },
];

/**
 * Native per-currency Trial Balance verification table with debit/credit parity
 * cards, account type filters, sticky header, and per-currency summary footer.
 */
export function TrialBalanceTab({
  report,
  isLoading,
  isError,
  errorMessage,
  onRetry,
  privacyMode,
  onDrilldownPath,
}: TrialBalanceTabProps) {
  const [search, setSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState<TrialTypeFilter>("ALL");

  const filteredRows = useMemo(() => {
    const rows = report?.rows ?? [];
    const query = search.trim().toLowerCase();
    return rows.filter((row) => {
      if (typeFilter !== "ALL" && row.accountType !== typeFilter) {
        return false;
      }
      if (!query) {
        return true;
      }
      return (
        row.path.toLowerCase().includes(query) ||
        row.currencyCode.toLowerCase().includes(query) ||
        row.accountType.toLowerCase().includes(query)
      );
    });
  }, [report?.rows, search, typeFilter]);

  return (
    <div className="space-y-3.5">
      {isError && (
        <ReportErrorAlert
          message={errorMessage ?? "Failed to compute Trial Balance."}
          onRetry={onRetry}
        />
      )}

      {report && report.totals.length > 0 && (
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
          {report.totals.map((total) => {
            const deltaMinor = total.totalDebitMinor - total.totalCreditMinor;
            return (
              <Panel key={total.currencyCode} className="px-3.5 py-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-xs font-semibold text-ink">
                    {total.currencyCode}
                  </span>
                  <Badge tone={total.balanced ? "positive" : "negative"} mono size="xs">
                    {total.balanced ? "Balanced ✓" : "Drift"}
                  </Badge>
                </div>
                <div className="mt-2 grid grid-cols-3 gap-2 font-mono text-[11px] tabular-nums">
                  <div>
                    <span className="block text-[9px] uppercase tracking-wider text-ink-muted">
                      Debits
                    </span>
                    <span className="text-ink-secondary">
                      {formatMinorMoney(total.totalDebitMinor, total.exponent, total.symbol, {
                        privacyBlur: privacyMode,
                      })}
                    </span>
                  </div>
                  <div className="text-right">
                    <span className="block text-[9px] uppercase tracking-wider text-ink-muted">
                      Credits
                    </span>
                    <span className="text-ink-secondary">
                      {formatMinorMoney(total.totalCreditMinor, total.exponent, total.symbol, {
                        privacyBlur: privacyMode,
                      })}
                    </span>
                  </div>
                  <div className="text-right">
                    <span className="block text-[9px] uppercase tracking-wider text-ink-muted">
                      Delta
                    </span>
                    <span
                      className={cn(
                        "font-medium",
                        privacyMode
                          ? "text-ink-muted"
                          : deltaMinor === 0
                            ? "text-positive"
                            : "text-negative",
                      )}
                    >
                      {formatMinorMoney(deltaMinor, total.exponent, total.symbol, {
                        showSign: deltaMinor !== 0,
                        privacyBlur: privacyMode,
                      })}
                    </span>
                  </div>
                </div>
              </Panel>
            );
          })}
        </div>
      )}

      <Panel className="overflow-hidden">
        <PanelHeader
          title={
            <span className="inline-flex items-center gap-2">
              <span>Native Per-Currency Trial Balance</span>
              {report && (
                <Badge tone="neutral" mono size="xs">
                  {filteredRows.length} / {report.rows.length}
                </Badge>
              )}
            </span>
          }
          actions={
            report && (
              <Badge tone={report.allBalanced ? "positive" : "negative"} mono size="xs">
                {report.allBalanced ? (
                  <span className="inline-flex items-center gap-1">
                    <CheckCircle2 aria-hidden="true" className="h-3 w-3" />
                    <span>All Currencies Balanced ✓</span>
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1">
                    <XCircle aria-hidden="true" className="h-3 w-3" />
                    <span>Currency Imbalance</span>
                  </span>
                )}
              </Badge>
            )
          }
        />

        <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-hairline bg-canvas/35 px-4 py-2">
          <div className="inline-flex flex-wrap items-center rounded-xs border border-hairline bg-canvas p-0.5">
            {TYPE_FILTER_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                onClick={() => setTypeFilter(opt.value)}
                className={cn(
                  "h-6 rounded-xs px-2 text-[11px] font-medium transition-colors cursor-pointer",
                  typeFilter === opt.value
                    ? "bg-elevated text-ink shadow-[inset_0_0_0_1px_var(--color-hairline-strong)]"
                    : "text-ink-muted hover:text-ink",
                )}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="w-60">
            <Input
              inputSize="sm"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Filter account path or currency..."
              leadingSlot={<Search className="h-3.5 w-3.5" />}
            />
          </div>
        </div>

        {report && (
          <div className="max-h-[460px] overflow-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead className="sticky top-0 z-10 bg-elevated">
                <tr className="border-b border-hairline font-mono text-[10px] uppercase tracking-wider text-ink-muted">
                  <th className="px-4 py-2 font-medium">Account Path</th>
                  <th className="w-24 px-3 py-2 font-medium">Type</th>
                  <th className="w-20 px-3 py-2 font-medium">Currency</th>
                  <th className="w-32 px-3 py-2 text-right font-medium">Debit</th>
                  <th className="w-32 px-3 py-2 text-right font-medium">Credit</th>
                  <th className="w-36 px-4 py-2 text-right font-medium">Ending Balance</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-hairline">
                {filteredRows.map((row) => {
                  const typeMeta = getAccountTypeMeta(row.accountType);
                  return (
                    <tr
                      key={`${row.accountId}-${row.currencyCode}`}
                      onClick={() => onDrilldownPath(row.path)}
                      className="cursor-pointer transition-colors hover:bg-hover/60"
                    >
                      <td className="px-4 py-2">
                        <div className="flex items-center gap-1.5">
                          <AccountPathDisplay path={row.path} />
                          {row.isSystem && (
                            <Badge tone="info" mono size="xs">
                              SYSTEM
                            </Badge>
                          )}
                        </div>
                      </td>
                      <td className="px-3 py-2">
                        <Badge tone={typeMeta.badgeTone} size="xs">
                          {typeMeta.label}
                        </Badge>
                      </td>
                      <td className="px-3 py-2 font-mono text-ink-secondary">{row.currencyCode}</td>
                      <td className="px-3 py-2 text-right font-mono text-ink-secondary tabular-nums">
                        {formatMinorMoney(row.debitMinor, row.exponent, row.symbol, {
                          privacyBlur: privacyMode,
                        })}
                      </td>
                      <td className="px-3 py-2 text-right font-mono text-ink-secondary tabular-nums">
                        {formatMinorMoney(row.creditMinor, row.exponent, row.symbol, {
                          privacyBlur: privacyMode,
                        })}
                      </td>
                      <td
                        className={cn(
                          "px-4 py-2 text-right font-mono font-medium tabular-nums",
                          privacyMode
                            ? "text-ink-muted"
                            : row.endingBalanceMinor >= 0
                              ? "text-ink"
                              : "text-negative",
                        )}
                      >
                        {formatMinorMoney(row.endingBalanceMinor, row.exponent, row.symbol, {
                          showSign: true,
                          privacyBlur: privacyMode,
                        })}
                      </td>
                    </tr>
                  );
                })}
                {filteredRows.length === 0 && (
                  <tr>
                    <td colSpan={6} className="px-4 py-6 text-center text-xs text-ink-muted">
                      No trial balance rows match the selected cutoff and filter.
                    </td>
                  </tr>
                )}
              </tbody>
              {report.totals.length > 0 && (
                <tfoot>
                  {report.totals.map((total) => (
                    <tr
                      key={`total-${total.currencyCode}`}
                      className="border-t border-hairline-strong bg-canvas/55 font-medium"
                    >
                      <td colSpan={2} className="px-4 py-2 text-ink">
                        Total ({total.currencyCode})
                      </td>
                      <td className="px-3 py-2 font-mono text-ink-secondary">
                        {total.currencyCode}
                      </td>
                      <td className="px-3 py-2 text-right font-mono text-ink tabular-nums">
                        {formatMinorMoney(total.totalDebitMinor, total.exponent, total.symbol, {
                          privacyBlur: privacyMode,
                        })}
                      </td>
                      <td className="px-3 py-2 text-right font-mono text-ink tabular-nums">
                        {formatMinorMoney(total.totalCreditMinor, total.exponent, total.symbol, {
                          privacyBlur: privacyMode,
                        })}
                      </td>
                      <td className="px-4 py-2 text-right">
                        <Badge tone={total.balanced ? "positive" : "negative"} mono size="xs">
                          {total.balanced ? "Balanced ✓" : "Drift"}
                        </Badge>
                      </td>
                    </tr>
                  ))}
                </tfoot>
              )}
            </table>
          </div>
        )}
      </Panel>

      {isLoading && !report && <ReportLoadingState label="Computing Trial Balance..." />}
    </div>
  );
}
