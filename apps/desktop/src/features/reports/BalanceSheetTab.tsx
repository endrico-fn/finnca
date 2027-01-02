import { CheckCircle2, XCircle } from "lucide-react";
import { AccountPathDisplay, Badge, Panel, PanelHeader } from "@/components/ui";
import type { BalanceSheetReport_Serialize } from "@/lib/bindings";
import { cn } from "@/lib/cn";
import { formatDisplayDate } from "@/lib/dates";
import { activateOnEnterOrSpace } from "@/lib/dom";
import { formatMinorMoney } from "@/lib/format";
import { useUiStore } from "@/stores/uiStore";
import {
  computeShareRatio,
  ReportErrorAlert,
  ReportKpiCard,
  ReportLoadingState,
} from "./ReportPrimitives";
import { StatementSectionTable } from "./StatementSectionTable";

export interface BalanceSheetTabProps {
  report?: BalanceSheetReport_Serialize;
  isLoading: boolean;
  isError: boolean;
  errorMessage?: string;
  onRetry: () => void;
  privacyMode: boolean;
  searchQuery?: string;
  groupByParent?: boolean;
  hideZeroBalances?: boolean;
  onDrilldownPath: (accountPath: string) => void;
}

export function BalanceSheetTab({
  report,
  isLoading,
  isError,
  errorMessage,
  onRetry,
  privacyMode,
  searchQuery = "",
  groupByParent = false,
  hideZeroBalances = false,
  onDrilldownPath,
}: BalanceSheetTabProps) {
  const dateFormat = useUiStore((state) => state.dateFormat);
  const normalizedSearch = searchQuery.trim().toLowerCase();
  const filteredEquityLines = report
    ? report.equityLines.filter((line) => {
        if (hideZeroBalances && line.baseMinor === 0) {
          return false;
        }
        if (normalizedSearch.length > 0 && !line.path.toLowerCase().includes(normalizedSearch)) {
          return false;
        }
        return true;
      })
    : [];

  const totalEquityAllMinor = report
    ? report.totalLiabilitiesAndEquityMinor - report.totalLiabilitiesMinor
    : 0;
  const debtToAsset =
    report && report.totalAssetsMinor > 0
      ? computeShareRatio(report.totalLiabilitiesMinor, report.totalAssetsMinor, privacyMode)
      : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-[var(--space-section-gap)]">
      {isError && (
        <ReportErrorAlert
          message={errorMessage ?? "Failed to compute Balance Sheet."}
          onRetry={onRetry}
        />
      )}

      {report && (
        <>
          <div className="grid shrink-0 grid-cols-2 gap-[var(--space-section-gap)] lg:grid-cols-4">
            <ReportKpiCard
              label="Total Assets"
              value={formatMinorMoney(
                report.totalAssetsMinor,
                report.baseExponent,
                report.baseSymbol,
                { privacyBlur: privacyMode },
              )}
              valueClassName="text-accent"
              subtitle={`${report.assetLines.length} active ${report.assetLines.length === 1 ? "account" : "accounts"}`}
            />

            <ReportKpiCard
              label="Total Liabilities"
              value={formatMinorMoney(
                report.totalLiabilitiesMinor,
                report.baseExponent,
                report.baseSymbol,
                { privacyBlur: privacyMode },
              )}
              valueClassName="text-warning"
              subtitle={
                debtToAsset && debtToAsset.label !== "—"
                  ? `Debt-to-Asset ${debtToAsset.label}`
                  : `${report.liabilityLines.length} obligations`
              }
            />

            <ReportKpiCard
              label="Total Equity"
              value={formatMinorMoney(totalEquityAllMinor, report.baseExponent, report.baseSymbol, {
                showSign: true,
                privacyBlur: privacyMode,
              })}
              subtitle={`FY Start: ${formatDisplayDate(report.fiscalYearStart, dateFormat)}`}
            />

            <ReportKpiCard
              label="Total Liabilities & Equity"
              value={formatMinorMoney(
                report.totalLiabilitiesAndEquityMinor,
                report.baseExponent,
                report.baseSymbol,
                { privacyBlur: privacyMode },
              )}
              badge={
                <Badge tone={report.equationBalanced ? "positive" : "negative"} mono size="xs">
                  {report.equationBalanced ? (
                    <span className="inline-flex items-center gap-1">
                      <CheckCircle2 aria-hidden="true" className="h-3 w-3" />
                      <span>A = L + E ✓ Balanced</span>
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1">
                      <XCircle aria-hidden="true" className="h-3 w-3" />
                      <span>A ≠ L + E · Imbalance</span>
                    </span>
                  )}
                </Badge>
              }
              subtitle={`As of ${formatDisplayDate(report.asOfDate, dateFormat)}`}
            />
          </div>

          <div className="grid min-h-0 flex-1 grid-cols-1 gap-[var(--space-section-gap)] lg:grid-cols-2">
            <StatementSectionTable
              title="Assets"
              lines={report.assetLines}
              emptyText="No posted Asset balances as of this date."
              totalLabel="Total Assets"
              totalMinor={report.totalAssetsMinor}
              baseCurrency={report.baseCurrency}
              baseSymbol={report.baseSymbol}
              baseExponent={report.baseExponent}
              compactPaths
              privacyMode={privacyMode}
              searchQuery={searchQuery}
              groupByParent={groupByParent}
              hideZeroBalances={hideZeroBalances}
              onDrilldownPath={onDrilldownPath}
            />

            <div className="flex min-h-0 flex-col gap-[var(--space-section-gap)]">
              <div className="flex min-h-0 flex-1 flex-col">
                <StatementSectionTable
                  title="Liabilities"
                  lines={report.liabilityLines}
                  emptyText="No posted Liability balances as of this date."
                  totalLabel="Total Liabilities"
                  totalMinor={report.totalLiabilitiesMinor}
                  baseCurrency={report.baseCurrency}
                  baseSymbol={report.baseSymbol}
                  baseExponent={report.baseExponent}
                  compactPaths
                  privacyMode={privacyMode}
                  searchQuery={searchQuery}
                  groupByParent={groupByParent}
                  hideZeroBalances={hideZeroBalances}
                  onDrilldownPath={onDrilldownPath}
                />
              </div>

              <Panel className="flex min-h-0 flex-1 flex-col overflow-hidden">
                <PanelHeader
                  className="shrink-0"
                  title="Equity, Retained Earnings & FX Translation"
                  actions={
                    <span className="font-mono text-xs font-semibold text-ink tabular-nums">
                      {formatMinorMoney(
                        totalEquityAllMinor,
                        report.baseExponent,
                        report.baseSymbol,
                        { showSign: true, privacyBlur: privacyMode },
                      )}
                    </span>
                  }
                />
                <div className="min-h-0 flex-1 overflow-auto">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead className="sticky top-0 z-[var(--z-sticky)] bg-elevated">
                      <tr className="border-b border-hairline font-mono text-caption uppercase tracking-wider text-ink-muted">
                        <th className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] font-medium">
                          Line Item / Account
                        </th>
                        <th className="w-36 px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right font-medium">
                          Amount ({report.baseCurrency})
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-hairline">
                      {filteredEquityLines.map((line) => (
                        <tr
                          key={line.path}
                          tabIndex={0}
                          onKeyDown={activateOnEnterOrSpace(() => onDrilldownPath(line.path))}
                          onClick={() => onDrilldownPath(line.path)}
                          className="cursor-pointer transition-colors hover:bg-hover/60"
                        >
                          <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)]">
                            <AccountPathDisplay path={line.path} compact />
                          </td>
                          <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right font-mono font-medium text-ink tabular-nums">
                            {formatMinorMoney(
                              line.baseMinor,
                              report.baseExponent,
                              report.baseSymbol,
                              { showSign: true, privacyBlur: privacyMode },
                            )}
                          </td>
                        </tr>
                      ))}
                      {filteredEquityLines.length === 0 &&
                        normalizedSearch.length > 0 &&
                        !"retained earnings virtual".includes(normalizedSearch) &&
                        !"current period net income".includes(normalizedSearch) &&
                        !"currency translation adjustment unrealized fx".includes(
                          normalizedSearch,
                        ) && (
                          <tr>
                            <td colSpan={2} className="px-4 py-4 text-center text-ink-muted">
                              No equity lines match your filter.
                            </td>
                          </tr>
                        )}
                      {(!normalizedSearch ||
                        "retained earnings virtual".includes(normalizedSearch)) && (
                        <tr className="bg-canvas/25">
                          <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-ink-secondary">
                            Virtual Retained Earnings (Prior Fiscal Years)
                          </td>
                          <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right font-mono text-ink tabular-nums">
                            {formatMinorMoney(
                              report.retainedEarningsMinor,
                              report.baseExponent,
                              report.baseSymbol,
                              { showSign: true, privacyBlur: privacyMode },
                            )}
                          </td>
                        </tr>
                      )}
                      {(!normalizedSearch ||
                        "current period net income".includes(normalizedSearch)) && (
                        <tr className="bg-canvas/25">
                          <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-ink-secondary">
                            Current Period Net Income (
                            {formatDisplayDate(report.fiscalYearStart, dateFormat)} ..{" "}
                            {formatDisplayDate(report.asOfDate, dateFormat)})
                          </td>
                          <td
                            className={cn(
                              "px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right font-mono tabular-nums",
                              privacyMode
                                ? "text-ink-muted"
                                : report.currentPeriodNetIncomeMinor >= 0
                                  ? "text-positive"
                                  : "text-negative",
                            )}
                          >
                            {formatMinorMoney(
                              report.currentPeriodNetIncomeMinor,
                              report.baseExponent,
                              report.baseSymbol,
                              { showSign: true, privacyBlur: privacyMode },
                            )}
                          </td>
                        </tr>
                      )}
                      {(!normalizedSearch ||
                        "currency translation adjustment unrealized fx".includes(
                          normalizedSearch,
                        )) && (
                        <tr className="bg-canvas/25">
                          <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-ink-secondary">
                            Currency Translation Adjustment (Unrealized FX)
                          </td>
                          <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right font-mono text-ink-secondary tabular-nums">
                            {formatMinorMoney(
                              report.translationAdjustmentMinor,
                              report.baseExponent,
                              report.baseSymbol,
                              { showSign: true, privacyBlur: privacyMode },
                            )}
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
                <div className="flex shrink-0 items-center justify-between border-t border-hairline-strong bg-canvas/70 px-4 py-2 text-xs font-medium">
                  <span className="text-ink">Total Liabilities & Equity</span>
                  <span className="font-mono text-ink tabular-nums">
                    {formatMinorMoney(
                      report.totalLiabilitiesAndEquityMinor,
                      report.baseExponent,
                      report.baseSymbol,
                      { privacyBlur: privacyMode },
                    )}
                  </span>
                </div>
              </Panel>
            </div>
          </div>
        </>
      )}

      {isLoading && !report && <ReportLoadingState label="Computing Balance Sheet..." />}
    </div>
  );
}
