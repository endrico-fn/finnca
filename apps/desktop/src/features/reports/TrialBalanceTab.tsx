import { CheckCircle2, Search, XCircle } from "lucide-react";
import { useMemo, useState } from "react";
import {
  AccountPathDisplay,
  Badge,
  Button,
  Input,
  Panel,
  PanelBody,
  PanelHeader,
} from "@/components/ui";
import { getAccountTypeMeta } from "@/features/accounts/accountMeta";
import type { TrialBalanceReport } from "@/lib/bindings";
import { cn } from "@/lib/cn";
import { formatMinorMoney } from "@/lib/format";

export interface TrialBalanceTabProps {
  report?: TrialBalanceReport;
  isLoading: boolean;
  isError: boolean;
  errorMessage?: string;
  onRetry: () => void;
  asOfDate: string;
  onAsOfDateChange: (value: string) => void;
  privacyMode: boolean;
  onDrilldownPath: (accountPath: string) => void;
}

/**
 * Native per-currency Trial Balance verification table with debit/credit parity summaries.
 */
export function TrialBalanceTab({
  report,
  isLoading,
  isError,
  errorMessage,
  onRetry,
  asOfDate,
  onAsOfDateChange,
  privacyMode,
  onDrilldownPath,
}: TrialBalanceTabProps) {
  const [search, setSearch] = useState("");

  const filteredRows = useMemo(() => {
    const rows = report?.rows ?? [];
    const query = search.trim().toLowerCase();
    if (!query) {
      return rows;
    }
    return rows.filter(
      (row) =>
        row.path.toLowerCase().includes(query) ||
        row.currencyCode.toLowerCase().includes(query) ||
        row.accountType.toLowerCase().includes(query),
    );
  }, [report?.rows, search]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3 rounded-md border border-hairline bg-surface px-4 py-3">
        <div className="flex flex-wrap items-end gap-3">
          <div className="space-y-1">
            <label
              htmlFor="trial-as-of-date"
              className="block font-mono text-[10px] uppercase tracking-wider text-ink-muted"
            >
              As of Date
            </label>
            <Input
              id="trial-as-of-date"
              type="date"
              inputSize="sm"
              mono
              value={asOfDate}
              onChange={(event) => onAsOfDateChange(event.target.value)}
            />
          </div>

          <div className="w-64">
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
          <Badge tone={report.allBalanced ? "positive" : "negative"} mono size="sm">
            {report.allBalanced ? (
              <span className="inline-flex items-center gap-1">
                <CheckCircle2 aria-hidden="true" className="h-3.5 w-3.5" />
                <span>All Currencies Balanced ✓</span>
              </span>
            ) : (
              <span className="inline-flex items-center gap-1">
                <XCircle aria-hidden="true" className="h-3.5 w-3.5" />
                <span>Currency Imbalance</span>
              </span>
            )}
          </Badge>
        )}
      </div>

      {isError && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-sm border border-negative-border bg-negative-subtle px-3.5 py-2.5 text-xs text-negative"
        >
          <span>{errorMessage ?? "Failed to compute Trial Balance."}</span>
          <Button size="xs" variant="secondary" onClick={onRetry}>
            Retry
          </Button>
        </div>
      )}

      {report && (
        <>
          {report.totals.length > 0 && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {report.totals.map((total) => (
                <Panel key={total.currencyCode} className="px-4 py-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-xs font-semibold text-ink">
                      {total.currencyCode}
                    </span>
                    <Badge tone={total.balanced ? "positive" : "negative"} mono size="xs">
                      {total.balanced ? "Balanced ✓" : "Drift"}
                    </Badge>
                  </div>
                  <div className="mt-2 grid grid-cols-2 gap-2 font-mono text-[11px] tabular-nums">
                    <div>
                      <span className="block text-[10px] text-ink-muted">DEBITS</span>
                      <span className="text-ink-secondary">
                        {formatMinorMoney(total.totalDebitMinor, total.exponent, total.symbol, {
                          privacyBlur: privacyMode,
                        })}
                      </span>
                    </div>
                    <div className="text-right">
                      <span className="block text-[10px] text-ink-muted">CREDITS</span>
                      <span className="text-ink-secondary">
                        {formatMinorMoney(total.totalCreditMinor, total.exponent, total.symbol, {
                          privacyBlur: privacyMode,
                        })}
                      </span>
                    </div>
                  </div>
                </Panel>
              ))}
            </div>
          )}

          <Panel>
            <PanelHeader
              title="Native Per-Currency Trial Balance"
              description={`${filteredRows.length} account-currency balances as of ${report.asOfDate}`}
            />
            <PanelBody compact>
              <div className="max-h-[480px] overflow-auto">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-hairline font-mono text-[10px] uppercase tracking-wider text-ink-muted">
                      <th className="px-3 py-2 font-medium">Account Path</th>
                      <th className="px-3 py-2 font-medium">Type</th>
                      <th className="px-3 py-2 font-medium">Currency</th>
                      <th className="px-3 py-2 text-right font-medium">Debit</th>
                      <th className="px-3 py-2 text-right font-medium">Credit</th>
                      <th className="px-3 py-2 text-right font-medium">Ending Balance</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-hairline">
                    {filteredRows.map((row) => {
                      const typeMeta = getAccountTypeMeta(row.accountType);
                      return (
                        <tr
                          key={`${row.accountId}-${row.currencyCode}`}
                          onClick={() => onDrilldownPath(row.path)}
                          className="cursor-pointer hover:bg-hover/60"
                        >
                          <td className="px-3 py-2">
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
                          <td className="px-3 py-2 font-mono text-ink-secondary">
                            {row.currencyCode}
                          </td>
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
                              "px-3 py-2 text-right font-mono font-medium tabular-nums",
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
                        <td colSpan={6} className="px-3 py-6 text-center text-xs text-ink-muted">
                          No trial balance rows match the selected cutoff and filter.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </PanelBody>
          </Panel>
        </>
      )}

      {isLoading && !report && (
        <Panel className="px-4 py-8 text-center font-mono text-xs text-ink-muted">
          Computing Trial Balance...
        </Panel>
      )}
    </div>
  );
}
