import { AccountPathDisplay, Badge, Panel, PanelHeader } from "@/components/ui";
import type { IncomeStatementReport_Serialize, StatementLine_Serialize } from "@/lib/bindings";
import { cn } from "@/lib/cn";
import { formatPercentageValue, getDeltaBadgeTone } from "@/lib/dates";
import { formatMinorMoney } from "@/lib/format";
import {
  computeShareRatio,
  ReportErrorAlert,
  ReportKpiCard,
  ReportLoadingState,
} from "./ReportPrimitives";

export interface IncomeStatementTabProps {
  report?: IncomeStatementReport_Serialize;
  isLoading: boolean;
  isError: boolean;
  errorMessage?: string;
  onRetry: () => void;
  comparePrior: boolean;
  privacyMode: boolean;
  onDrilldownPath: (accountPath: string) => void;
}

interface StatementSectionTableProps {
  title: string;
  emptyText: string;
  lines: readonly StatementLine_Serialize[];
  totalLabel: string;
  totalMinor: number;
  barToneClass: string;
  baseCurrency: string;
  baseSymbol: string;
  baseExponent: number;
  comparePrior: boolean;
  privacyMode: boolean;
  invertDeltaPolarity?: boolean;
  onDrilldownPath: (accountPath: string) => void;
}

function StatementSectionTable({
  title,
  emptyText,
  lines,
  totalLabel,
  totalMinor,
  barToneClass,
  baseCurrency,
  baseSymbol,
  baseExponent,
  comparePrior,
  privacyMode,
  invertDeltaPolarity = false,
  onDrilldownPath,
}: StatementSectionTableProps) {
  return (
    <Panel className="overflow-hidden">
      <PanelHeader
        title={
          <span className="inline-flex items-center gap-2">
            <span>{title}</span>
            <Badge tone="neutral" mono size="xs">
              {lines.length}
            </Badge>
          </span>
        }
        actions={
          <span className="font-mono text-xs font-semibold text-ink tabular-nums">
            {formatMinorMoney(totalMinor, baseExponent, baseSymbol, { privacyBlur: privacyMode })}
          </span>
        }
      />

      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-hairline bg-elevated/45 font-mono text-[10px] uppercase tracking-wider text-ink-muted">
              <th className="px-4 py-2 font-medium">Account Path</th>
              <th className="w-40 px-3 py-2 text-right font-medium">Share</th>
              <th className="w-32 px-3 py-2 text-right font-medium">Native</th>
              <th className="w-36 px-4 py-2 text-right font-medium">Base ({baseCurrency})</th>
              {comparePrior && (
                <>
                  <th className="w-32 px-3 py-2 text-right font-medium">Prior ({baseCurrency})</th>
                  <th className="w-24 px-4 py-2 text-right font-medium">Delta</th>
                </>
              )}
            </tr>
          </thead>
          <tbody className="divide-y divide-hairline">
            {lines.map((line) => {
              const showNative =
                line.nativeCurrency &&
                line.nativeCurrency !== baseCurrency &&
                line.nativeMinor !== null &&
                line.nativeExponent !== null &&
                line.nativeSymbol !== null;
              const share = computeShareRatio(
                Math.abs(line.baseMinor),
                Math.abs(totalMinor),
                privacyMode,
              );
              const barWidth =
                share.pct !== null ? Math.max(2, Math.min(100, share.pct)) : privacyMode ? 35 : 0;

              return (
                <tr
                  key={line.path}
                  onClick={() => onDrilldownPath(line.path)}
                  className="cursor-pointer transition-colors hover:bg-hover/60"
                >
                  <td className="px-4 py-2">
                    <AccountPathDisplay path={line.path} />
                  </td>
                  <td className="px-3 py-2">
                    <div className="flex items-center justify-end gap-2">
                      <div className="hidden h-1 w-14 overflow-hidden rounded-xs bg-canvas sm:block">
                        <div
                          className={cn("h-full rounded-none", barToneClass)}
                          style={{ width: `${barWidth}%` }}
                        />
                      </div>
                      <span className="w-12 text-right font-mono text-[11px] text-ink-muted tabular-nums">
                        {share.label}
                      </span>
                    </div>
                  </td>
                  <td className="px-3 py-2 text-right font-mono text-[11px] text-ink-muted tabular-nums">
                    {showNative &&
                    line.nativeMinor !== null &&
                    line.nativeExponent !== null &&
                    line.nativeSymbol !== null
                      ? formatMinorMoney(line.nativeMinor, line.nativeExponent, line.nativeSymbol, {
                          privacyBlur: privacyMode,
                        })
                      : "—"}
                  </td>
                  <td className="px-4 py-2 text-right font-mono font-medium text-ink tabular-nums">
                    {formatMinorMoney(line.baseMinor, baseExponent, baseSymbol, {
                      privacyBlur: privacyMode,
                    })}
                  </td>
                  {comparePrior && (
                    <>
                      <td className="px-3 py-2 text-right font-mono text-ink-secondary tabular-nums">
                        {line.priorBaseMinor !== null
                          ? formatMinorMoney(line.priorBaseMinor, baseExponent, baseSymbol, {
                              privacyBlur: privacyMode,
                            })
                          : "—"}
                      </td>
                      <td className="px-4 py-2 text-right">
                        {line.deltaPct ? (
                          <Badge
                            tone={
                              privacyMode
                                ? "neutral"
                                : getDeltaBadgeTone(line.deltaPct, invertDeltaPolarity)
                            }
                            mono
                            size="xs"
                          >
                            {formatPercentageValue(line.deltaPct, privacyMode)}
                          </Badge>
                        ) : (
                          <span className="font-mono text-ink-subtle">—</span>
                        )}
                      </td>
                    </>
                  )}
                </tr>
              );
            })}
            {lines.length === 0 && (
              <tr>
                <td
                  colSpan={comparePrior ? 6 : 4}
                  className="px-4 py-5 text-center text-xs text-ink-muted"
                >
                  {emptyText}
                </td>
              </tr>
            )}
          </tbody>
          <tfoot>
            <tr className="border-t border-hairline-strong bg-canvas/55 font-medium">
              <td colSpan={3} className="px-4 py-2 text-ink">
                {totalLabel}
              </td>
              <td className="px-4 py-2 text-right font-mono text-ink tabular-nums">
                {formatMinorMoney(totalMinor, baseExponent, baseSymbol, {
                  privacyBlur: privacyMode,
                })}
              </td>
              {comparePrior && <td colSpan={2} />}
            </tr>
          </tfoot>
        </table>
      </div>
    </Panel>
  );
}

/**
 * Period Profit & Loss / Income Statement workbench tab with margins, share
 * breakdown, prior-period comparison, and ledger drilldown.
 */
export function IncomeStatementTab({
  report,
  isLoading,
  isError,
  errorMessage,
  onRetry,
  comparePrior,
  privacyMode,
  onDrilldownPath,
}: IncomeStatementTabProps) {
  const netMargin = report
    ? computeShareRatio(report.netIncomeMinor, report.totalIncomeMinor, privacyMode)
    : null;
  const expenseRatio = report
    ? computeShareRatio(report.totalExpenseMinor, report.totalIncomeMinor, privacyMode)
    : null;

  return (
    <div className="space-y-3.5">
      {isError && (
        <ReportErrorAlert
          message={errorMessage ?? "Failed to compute Income Statement."}
          onRetry={onRetry}
        />
      )}

      {report && (
        <>
          <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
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
                expenseRatio?.label !== "—"
                  ? `${expenseRatio?.label} of income`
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
                  ? `Prior (${report.priorDateFrom} .. ${report.priorDateTo}): ${
                      report.priorNetIncomeMinor !== null
                        ? formatMinorMoney(
                            report.priorNetIncomeMinor,
                            report.baseExponent,
                            report.baseSymbol,
                            { showSign: true, privacyBlur: privacyMode },
                          )
                        : "—"
                    }`
                  : `${report.dateFrom} → ${report.dateTo}`
              }
            />

            <ReportKpiCard
              label="Net Margin"
              value={netMargin?.label ?? "—"}
              valueClassName={
                privacyMode || netMargin?.pct === null
                  ? "text-ink"
                  : (netMargin?.pct ?? 0) >= 0
                    ? "text-accent"
                    : "text-negative"
              }
              subtitle="Net income / total income"
            />
          </div>

          <StatementSectionTable
            title="Revenue & Income"
            emptyText="No posted Income entries in the selected date window."
            lines={report.incomeLines}
            totalLabel="Total Income"
            totalMinor={report.totalIncomeMinor}
            barToneClass="bg-positive"
            baseCurrency={report.baseCurrency}
            baseSymbol={report.baseSymbol}
            baseExponent={report.baseExponent}
            comparePrior={comparePrior}
            privacyMode={privacyMode}
            onDrilldownPath={onDrilldownPath}
          />

          <StatementSectionTable
            title="Operating & Personal Expenses"
            emptyText="No posted Expense entries in the selected date window."
            lines={report.expenseLines}
            totalLabel="Total Expenses"
            totalMinor={report.totalExpenseMinor}
            barToneClass="bg-negative"
            baseCurrency={report.baseCurrency}
            baseSymbol={report.baseSymbol}
            baseExponent={report.baseExponent}
            comparePrior={comparePrior}
            privacyMode={privacyMode}
            invertDeltaPolarity
            onDrilldownPath={onDrilldownPath}
          />

          <Panel className="flex flex-wrap items-center justify-between gap-3 border-hairline-strong bg-elevated/50 px-4 py-2.5">
            <div className="flex items-center gap-2">
              <span className="text-xs font-semibold text-ink">Net Income (Bottom Line)</span>
              <span className="font-mono text-[10px] text-ink-muted">
                Total Income − Total Expenses
              </span>
            </div>
            <div className="flex items-center gap-3 font-mono tabular-nums">
              {netMargin && netMargin.label !== "—" && (
                <Badge tone="neutral" mono size="xs">
                  Margin {netMargin.label}
                </Badge>
              )}
              <span
                className={cn(
                  "text-sm font-semibold",
                  privacyMode
                    ? "text-ink"
                    : report.netIncomeMinor >= 0
                      ? "text-positive"
                      : "text-negative",
                )}
              >
                {formatMinorMoney(report.netIncomeMinor, report.baseExponent, report.baseSymbol, {
                  showSign: true,
                  privacyBlur: privacyMode,
                })}
              </span>
            </div>
          </Panel>
        </>
      )}

      {isLoading && !report && <ReportLoadingState label="Computing Income Statement..." />}
    </div>
  );
}
