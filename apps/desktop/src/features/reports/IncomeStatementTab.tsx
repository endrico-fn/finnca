import { AccountPathDisplay, Badge, Panel, PanelHeader } from "@/components/ui";
import type {
  IncomeStatementReport_Serialize,
  MultiPeriodPnlReport_Serialize,
  MultiPeriodPnlRow_Serialize,
} from "@/lib/bindings";
import { cn } from "@/lib/cn";
import { formatDisplayDate, formatPercentageValue, getDeltaBadgeTone } from "@/lib/dates";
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

export type IncomeViewMode = "summary" | "monthly";

export const INCOME_VIEW_MODE_OPTIONS: ReadonlyArray<{ value: IncomeViewMode; label: string }> = [
  { value: "summary", label: "Summary" },
  { value: "monthly", label: "Monthly Matrix" },
];

export interface IncomeStatementTabProps {
  report?: IncomeStatementReport_Serialize;
  multiPeriodReport?: MultiPeriodPnlReport_Serialize;
  viewMode?: IncomeViewMode;
  isLoading: boolean;
  isError: boolean;
  errorMessage?: string;
  onRetry: () => void;
  comparePrior: boolean;
  privacyMode: boolean;
  searchQuery?: string;
  groupByParent?: boolean;
  hideZeroBalances?: boolean;
  onDrilldownPath: (accountPath: string) => void;
}

function filterMatrixRows(
  rows: readonly MultiPeriodPnlRow_Serialize[],
  searchQuery: string,
  hideZeroBalances: boolean,
): MultiPeriodPnlRow_Serialize[] {
  const q = searchQuery.trim().toLowerCase();
  return rows.filter((row) => {
    if (hideZeroBalances && row.totalMinor === 0 && row.monthlyMinors.every((v) => v === 0)) {
      return false;
    }
    if (!q) {
      return true;
    }
    return row.path.toLowerCase().includes(q) || row.groupPrefix.toLowerCase().includes(q);
  });
}

export function IncomeStatementTab({
  report,
  multiPeriodReport,
  viewMode = "summary",
  isLoading,
  isError,
  errorMessage,
  onRetry,
  comparePrior,
  privacyMode,
  searchQuery = "",
  groupByParent = false,
  hideZeroBalances = false,
  onDrilldownPath,
}: IncomeStatementTabProps) {
  const dateFormat = useUiStore((state) => state.dateFormat);
  const netMargin =
    report && report.totalIncomeMinor > 0
      ? computeShareRatio(report.netIncomeMinor, report.totalIncomeMinor, privacyMode)
      : null;
  const expenseRatio =
    report && report.totalIncomeMinor > 0
      ? computeShareRatio(report.totalExpenseMinor, report.totalIncomeMinor, privacyMode)
      : null;

  const filteredIncomeMatrix = multiPeriodReport
    ? filterMatrixRows(multiPeriodReport.incomeRows, searchQuery, hideZeroBalances)
    : [];
  const filteredExpenseMatrix = multiPeriodReport
    ? filterMatrixRows(multiPeriodReport.expenseRows, searchQuery, hideZeroBalances)
    : [];

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-[var(--space-section-gap)]">
      {isError && (
        <ReportErrorAlert
          message={errorMessage ?? "Failed to compute Income Statement."}
          onRetry={onRetry}
        />
      )}

      {viewMode === "monthly" ? (
        multiPeriodReport ? (
          <Panel className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <PanelHeader
              className="shrink-0"
              title="Monthly Income & Expense Comparison Matrix"
              actions={
                <Badge tone="accent" mono size="xs">
                  {multiPeriodReport.baseCurrency}
                </Badge>
              }
            />
            <div className="min-h-0 flex-1 overflow-auto">
              <table className="w-full min-w-[680px] border-collapse text-left text-xs">
                <thead className="sticky top-0 z-[var(--z-sticky)] bg-elevated">
                  <tr className="border-b border-hairline font-mono text-caption uppercase tracking-wider text-ink-muted">
                    <th className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] font-medium">
                      Account Path
                    </th>
                    {multiPeriodReport.months.map((month) => (
                      <th
                        key={month}
                        className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right font-medium"
                      >
                        {month}
                      </th>
                    ))}
                    <th className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right font-medium">
                      Total
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-hairline">
                  {filteredIncomeMatrix.map((row) => (
                    <tr
                      key={`inc-${row.path}`}
                      tabIndex={0}
                      onKeyDown={activateOnEnterOrSpace(() => onDrilldownPath(row.path))}
                      onClick={() => onDrilldownPath(row.path)}
                      className="cursor-pointer transition-colors hover:bg-hover/60"
                    >
                      <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)]">
                        <AccountPathDisplay path={row.path} compact />
                      </td>
                      {row.monthlyMinors.map((minor, idx) => (
                        <td
                          key={`${row.path}-${multiPeriodReport.months[idx]}`}
                          className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right font-mono text-positive tabular-nums"
                        >
                          {formatMinorMoney(
                            minor,
                            multiPeriodReport.baseExponent,
                            multiPeriodReport.baseSymbol,
                            { privacyBlur: privacyMode },
                          )}
                        </td>
                      ))}
                      <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right font-mono font-medium text-positive tabular-nums">
                        {formatMinorMoney(
                          row.totalMinor,
                          multiPeriodReport.baseExponent,
                          multiPeriodReport.baseSymbol,
                          { privacyBlur: privacyMode },
                        )}
                      </td>
                    </tr>
                  ))}
                  {filteredExpenseMatrix.map((row) => (
                    <tr
                      key={`exp-${row.path}`}
                      tabIndex={0}
                      onKeyDown={activateOnEnterOrSpace(() => onDrilldownPath(row.path))}
                      onClick={() => onDrilldownPath(row.path)}
                      className="cursor-pointer transition-colors hover:bg-hover/60"
                    >
                      <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)]">
                        <AccountPathDisplay path={row.path} compact />
                      </td>
                      {row.monthlyMinors.map((minor, idx) => (
                        <td
                          key={`${row.path}-${multiPeriodReport.months[idx]}`}
                          className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right font-mono text-ink-secondary tabular-nums"
                        >
                          {formatMinorMoney(
                            minor,
                            multiPeriodReport.baseExponent,
                            multiPeriodReport.baseSymbol,
                            { privacyBlur: privacyMode },
                          )}
                        </td>
                      ))}
                      <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right font-mono font-medium text-negative tabular-nums">
                        {formatMinorMoney(
                          row.totalMinor,
                          multiPeriodReport.baseExponent,
                          multiPeriodReport.baseSymbol,
                          { privacyBlur: privacyMode },
                        )}
                      </td>
                    </tr>
                  ))}
                  {filteredIncomeMatrix.length === 0 && filteredExpenseMatrix.length === 0 && (
                    <tr>
                      <td
                        colSpan={multiPeriodReport.months.length + 2}
                        className="px-4 py-8 text-center text-xs text-ink-muted"
                      >
                        No monthly Income or Expense activity matches your filters.
                      </td>
                    </tr>
                  )}
                </tbody>
                <tfoot className="divide-y divide-hairline border-t border-hairline-strong bg-canvas/70 font-mono text-xs font-medium">
                  <tr>
                    <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-ink-secondary">
                      Total Income
                    </td>
                    {multiPeriodReport.monthlyIncomeTotals.map((minor, idx) => (
                      <td
                        key={`inc-${multiPeriodReport.months[idx]}`}
                        className={cn(
                          "px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right tabular-nums",
                          privacyMode ? "text-ink" : "text-positive",
                        )}
                      >
                        {formatMinorMoney(
                          minor,
                          multiPeriodReport.baseExponent,
                          multiPeriodReport.baseSymbol,
                          { privacyBlur: privacyMode },
                        )}
                      </td>
                    ))}
                    <td
                      className={cn(
                        "px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right font-semibold tabular-nums",
                        privacyMode ? "text-ink" : "text-positive",
                      )}
                    >
                      {formatMinorMoney(
                        multiPeriodReport.monthlyIncomeTotals.reduce((a, b) => a + b, 0),
                        multiPeriodReport.baseExponent,
                        multiPeriodReport.baseSymbol,
                        { privacyBlur: privacyMode },
                      )}
                    </td>
                  </tr>
                  <tr>
                    <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-ink-secondary">
                      Total Expenses
                    </td>
                    {multiPeriodReport.monthlyExpenseTotals.map((minor, idx) => (
                      <td
                        key={`exp-${multiPeriodReport.months[idx]}`}
                        className={cn(
                          "px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right tabular-nums",
                          privacyMode ? "text-ink" : "text-negative",
                        )}
                      >
                        {formatMinorMoney(
                          minor,
                          multiPeriodReport.baseExponent,
                          multiPeriodReport.baseSymbol,
                          { privacyBlur: privacyMode },
                        )}
                      </td>
                    ))}
                    <td
                      className={cn(
                        "px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right font-semibold tabular-nums",
                        privacyMode ? "text-ink" : "text-negative",
                      )}
                    >
                      {formatMinorMoney(
                        multiPeriodReport.monthlyExpenseTotals.reduce((a, b) => a + b, 0),
                        multiPeriodReport.baseExponent,
                        multiPeriodReport.baseSymbol,
                        { privacyBlur: privacyMode },
                      )}
                    </td>
                  </tr>
                  <tr>
                    <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-ink">
                      Net Income
                    </td>
                    {multiPeriodReport.monthlyNetTotals.map((minor, idx) => (
                      <td
                        key={`net-${multiPeriodReport.months[idx]}`}
                        className={cn(
                          "px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right tabular-nums",
                          privacyMode ? "text-ink" : minor >= 0 ? "text-positive" : "text-negative",
                        )}
                      >
                        {formatMinorMoney(
                          minor,
                          multiPeriodReport.baseExponent,
                          multiPeriodReport.baseSymbol,
                          { showSign: true, privacyBlur: privacyMode },
                        )}
                      </td>
                    ))}
                    <td
                      className={cn(
                        "px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right font-semibold tabular-nums",
                        privacyMode
                          ? "text-ink"
                          : multiPeriodReport.monthlyNetTotals.reduce((a, b) => a + b, 0) >= 0
                            ? "text-positive"
                            : "text-negative",
                      )}
                    >
                      {formatMinorMoney(
                        multiPeriodReport.monthlyNetTotals.reduce((a, b) => a + b, 0),
                        multiPeriodReport.baseExponent,
                        multiPeriodReport.baseSymbol,
                        { showSign: true, privacyBlur: privacyMode },
                      )}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </Panel>
        ) : (
          isLoading && <ReportLoadingState label="Computing Monthly P&L Matrix..." />
        )
      ) : (
        <>
          {report && (
            <>
              <div className="grid shrink-0 grid-cols-2 gap-[var(--space-section-gap)] lg:grid-cols-4">
                <ReportKpiCard
                  label="Total Income"
                  value={formatMinorMoney(
                    report.totalIncomeMinor,
                    report.baseExponent,
                    report.baseSymbol,
                    { privacyBlur: privacyMode },
                  )}
                  valueClassName="text-positive"
                  subtitle={`${report.incomeLines.length} active ${report.incomeLines.length === 1 ? "source" : "sources"}`}
                />

                <ReportKpiCard
                  label="Total Expenses"
                  value={formatMinorMoney(
                    report.totalExpenseMinor,
                    report.baseExponent,
                    report.baseSymbol,
                    { privacyBlur: privacyMode },
                  )}
                  valueClassName="text-negative"
                  subtitle={
                    expenseRatio && expenseRatio.label !== "—"
                      ? `${expenseRatio.label} of income`
                      : `${report.expenseLines.length} categories`
                  }
                />

                <ReportKpiCard
                  label="Net Income"
                  value={formatMinorMoney(
                    report.netIncomeMinor,
                    report.baseExponent,
                    report.baseSymbol,
                    { showSign: true, privacyBlur: privacyMode },
                  )}
                  valueClassName={
                    privacyMode
                      ? "text-ink"
                      : report.netIncomeMinor >= 0
                        ? "text-positive"
                        : "text-negative"
                  }
                  badge={
                    comparePrior && report.netIncomeDeltaPct ? (
                      <Badge
                        tone={privacyMode ? "neutral" : getDeltaBadgeTone(report.netIncomeDeltaPct)}
                        mono
                        size="xs"
                      >
                        {formatPercentageValue(report.netIncomeDeltaPct, privacyMode)}
                      </Badge>
                    ) : undefined
                  }
                  subtitle={
                    comparePrior && report.priorDateFrom && report.priorDateTo
                      ? `Prior (${formatDisplayDate(report.priorDateFrom, dateFormat)} .. ${formatDisplayDate(report.priorDateTo, dateFormat)}): ${
                          report.priorNetIncomeMinor !== null
                            ? formatMinorMoney(
                                report.priorNetIncomeMinor,
                                report.baseExponent,
                                report.baseSymbol,
                                { showSign: true, privacyBlur: privacyMode },
                              )
                            : "—"
                        }`
                      : `${formatDisplayDate(report.dateFrom, dateFormat)} → ${formatDisplayDate(report.dateTo, dateFormat)}`
                  }
                />

                <ReportKpiCard
                  label="Net Margin"
                  value={netMargin?.label ?? "—"}
                  valueClassName={
                    privacyMode || !netMargin || netMargin.pct === null
                      ? "text-ink"
                      : netMargin.pct >= 0
                        ? "text-accent"
                        : "text-negative"
                  }
                  subtitle="Net income / total income"
                />
              </div>

              <div
                className={cn(
                  "grid min-h-0 flex-1 grid-cols-1 gap-[var(--space-section-gap)]",
                  !comparePrior && "lg:grid-cols-2",
                )}
              >
                <StatementSectionTable
                  title="Revenue & Income"
                  emptyText="No posted Income entries in the selected date window."
                  lines={report.incomeLines}
                  totalLabel="Total Income"
                  totalMinor={report.totalIncomeMinor}
                  barToneClass="bg-positive"
                  showShareBar
                  baseCurrency={report.baseCurrency}
                  baseSymbol={report.baseSymbol}
                  baseExponent={report.baseExponent}
                  comparePrior={comparePrior}
                  privacyMode={privacyMode}
                  searchQuery={searchQuery}
                  groupByParent={groupByParent}
                  hideZeroBalances={hideZeroBalances}
                  onDrilldownPath={onDrilldownPath}
                />

                <StatementSectionTable
                  title="Operating & Personal Expenses"
                  emptyText="No posted Expense entries in the selected date window."
                  lines={report.expenseLines}
                  totalLabel="Total Expenses"
                  totalMinor={report.totalExpenseMinor}
                  barToneClass="bg-negative"
                  showShareBar
                  baseCurrency={report.baseCurrency}
                  baseSymbol={report.baseSymbol}
                  baseExponent={report.baseExponent}
                  comparePrior={comparePrior}
                  privacyMode={privacyMode}
                  searchQuery={searchQuery}
                  groupByParent={groupByParent}
                  hideZeroBalances={hideZeroBalances}
                  invertDeltaPolarity
                  onDrilldownPath={onDrilldownPath}
                />
              </div>
            </>
          )}

          {isLoading && !report && <ReportLoadingState label="Computing Income Statement..." />}
        </>
      )}
    </div>
  );
}
