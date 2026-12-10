import { GitCompareArrows } from "lucide-react";
import {
  AccountPathDisplay,
  Badge,
  Button,
  Input,
  Panel,
  PanelBody,
  PanelHeader,
} from "@/components/ui";
import type { IncomeStatementReport_Serialize, StatementLine_Serialize } from "@/lib/bindings";
import { cn } from "@/lib/cn";
import { formatPercentageValue, getDeltaBadgeTone } from "@/lib/dates";
import { formatMinorMoney } from "@/lib/format";

export interface IncomeStatementTabProps {
  report?: IncomeStatementReport_Serialize;
  isLoading: boolean;
  isError: boolean;
  errorMessage?: string;
  onRetry: () => void;
  dateFrom: string;
  dateTo: string;
  onDateFromChange: (value: string) => void;
  onDateToChange: (value: string) => void;
  onApplyPreset: (preset: "MTD" | "QTD" | "YTD") => void;
  comparePrior: boolean;
  onComparePriorChange: (next: boolean) => void;
  privacyMode: boolean;
  onDrilldownPath: (accountPath: string) => void;
}

interface StatementSectionTableProps {
  title: string;
  emptyText: string;
  lines: readonly StatementLine_Serialize[];
  totalLabel: string;
  totalMinor: number;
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
  baseCurrency,
  baseSymbol,
  baseExponent,
  comparePrior,
  privacyMode,
  invertDeltaPolarity = false,
  onDrilldownPath,
}: StatementSectionTableProps) {
  return (
    <Panel>
      <PanelHeader
        title={title}
        actions={
          <span className="font-mono text-xs font-semibold text-ink tabular-nums">
            {formatMinorMoney(totalMinor, baseExponent, baseSymbol, { privacyBlur: privacyMode })}
          </span>
        }
      />
      <PanelBody compact>
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-hairline font-mono text-[10px] uppercase tracking-wider text-ink-muted">
                <th className="px-3 py-2 font-medium">Account Path</th>
                <th className="px-3 py-2 font-medium">Category</th>
                <th className="px-3 py-2 text-right font-medium">Native</th>
                <th className="px-3 py-2 text-right font-medium">Base ({baseCurrency})</th>
                {comparePrior && (
                  <>
                    <th className="px-3 py-2 text-right font-medium">Prior ({baseCurrency})</th>
                    <th className="px-3 py-2 text-right font-medium">Delta</th>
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

                return (
                  <tr
                    key={line.path}
                    onClick={() => onDrilldownPath(line.path)}
                    className="cursor-pointer hover:bg-hover/60"
                  >
                    <td className="px-3 py-2">
                      <AccountPathDisplay path={line.path} />
                    </td>
                    <td className="px-3 py-2 font-mono text-[11px] text-ink-muted">
                      {line.groupPrefix}
                    </td>
                    <td className="px-3 py-2 text-right font-mono text-ink-muted tabular-nums">
                      {showNative &&
                      line.nativeMinor !== null &&
                      line.nativeExponent !== null &&
                      line.nativeSymbol !== null
                        ? formatMinorMoney(
                            line.nativeMinor,
                            line.nativeExponent,
                            line.nativeSymbol,
                            { privacyBlur: privacyMode },
                          )
                        : "—"}
                    </td>
                    <td className="px-3 py-2 text-right font-mono font-medium text-ink tabular-nums">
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
                        <td className="px-3 py-2 text-right">
                          {line.deltaPct ? (
                            <Badge
                              tone={getDeltaBadgeTone(line.deltaPct, invertDeltaPolarity)}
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
                    className="px-3 py-5 text-center text-xs text-ink-muted"
                  >
                    {emptyText}
                  </td>
                </tr>
              )}
            </tbody>
            <tfoot>
              <tr className="border-t border-hairline-strong bg-canvas/50 font-medium">
                <td colSpan={3} className="px-3 py-2 text-ink">
                  {totalLabel}
                </td>
                <td className="px-3 py-2 text-right font-mono text-ink tabular-nums">
                  {formatMinorMoney(totalMinor, baseExponent, baseSymbol, {
                    privacyBlur: privacyMode,
                  })}
                </td>
                {comparePrior && <td colSpan={2} />}
              </tr>
            </tfoot>
          </table>
        </div>
      </PanelBody>
    </Panel>
  );
}

/**
 * Period Profit & Loss / Income Statement workbench tab with prior-period comparison.
 */
export function IncomeStatementTab({
  report,
  isLoading,
  isError,
  errorMessage,
  onRetry,
  dateFrom,
  dateTo,
  onDateFromChange,
  onDateToChange,
  onApplyPreset,
  comparePrior,
  onComparePriorChange,
  privacyMode,
  onDrilldownPath,
}: IncomeStatementTabProps) {
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3 rounded-md border border-hairline bg-surface px-4 py-3">
        <div className="flex flex-wrap items-end gap-3">
          <div className="space-y-1">
            <label
              htmlFor="income-date-from"
              className="block font-mono text-[10px] uppercase tracking-wider text-ink-muted"
            >
              From Date
            </label>
            <Input
              id="income-date-from"
              type="date"
              inputSize="sm"
              mono
              value={dateFrom}
              onChange={(event) => onDateFromChange(event.target.value)}
            />
          </div>
          <div className="space-y-1">
            <label
              htmlFor="income-date-to"
              className="block font-mono text-[10px] uppercase tracking-wider text-ink-muted"
            >
              To Date
            </label>
            <Input
              id="income-date-to"
              type="date"
              inputSize="sm"
              mono
              value={dateTo}
              onChange={(event) => onDateToChange(event.target.value)}
            />
          </div>
          <div className="flex items-center gap-1">
            {(["MTD", "QTD", "YTD"] as const).map((preset) => (
              <Button
                key={preset}
                type="button"
                size="xs"
                variant="secondary"
                onClick={() => onApplyPreset(preset)}
              >
                <span className="font-mono">{preset}</span>
              </Button>
            ))}
          </div>
        </div>

        <Button
          type="button"
          size="sm"
          variant={comparePrior ? "primary" : "secondary"}
          aria-pressed={comparePrior}
          leftIcon={<GitCompareArrows className="h-3.5 w-3.5" />}
          onClick={() => onComparePriorChange(!comparePrior)}
        >
          Compare Prior Period
        </Button>
      </div>

      {isError && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-sm border border-negative-border bg-negative-subtle px-3.5 py-2.5 text-xs text-negative"
        >
          <span>{errorMessage ?? "Failed to compute Income Statement."}</span>
          <Button size="xs" variant="secondary" onClick={onRetry}>
            Retry
          </Button>
        </div>
      )}

      {report && (
        <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <Panel className="px-4 py-3">
              <div className="font-mono text-[10px] uppercase tracking-wider text-ink-muted">
                Total Income
              </div>
              <div className="mt-1 font-mono text-base font-semibold text-positive tabular-nums">
                {formatMinorMoney(report.totalIncomeMinor, report.baseExponent, report.baseSymbol, {
                  privacyBlur: privacyMode,
                })}
              </div>
            </Panel>

            <Panel className="px-4 py-3">
              <div className="font-mono text-[10px] uppercase tracking-wider text-ink-muted">
                Total Expenses
              </div>
              <div className="mt-1 font-mono text-base font-semibold text-negative tabular-nums">
                {formatMinorMoney(
                  report.totalExpenseMinor,
                  report.baseExponent,
                  report.baseSymbol,
                  { privacyBlur: privacyMode },
                )}
              </div>
            </Panel>

            <Panel className="px-4 py-3">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[10px] uppercase tracking-wider text-ink-muted">
                  Net Income
                </span>
                {comparePrior && report.netIncomeDeltaPct && (
                  <Badge tone={getDeltaBadgeTone(report.netIncomeDeltaPct)} mono size="xs">
                    {formatPercentageValue(report.netIncomeDeltaPct, privacyMode)}
                  </Badge>
                )}
              </div>
              <div
                className={cn(
                  "mt-1 font-mono text-base font-semibold tabular-nums",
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
              </div>
              {comparePrior && report.priorDateFrom && report.priorDateTo && (
                <div className="mt-0.5 font-mono text-[10px] text-ink-muted tabular-nums">
                  Prior ({report.priorDateFrom} .. {report.priorDateTo}):{" "}
                  {report.priorNetIncomeMinor !== null
                    ? formatMinorMoney(
                        report.priorNetIncomeMinor,
                        report.baseExponent,
                        report.baseSymbol,
                        { showSign: true, privacyBlur: privacyMode },
                      )
                    : "—"}
                </div>
              )}
            </Panel>
          </div>

          <StatementSectionTable
            title="Revenue & Income"
            emptyText="No posted Income entries in the selected date window."
            lines={report.incomeLines}
            totalLabel="Total Income"
            totalMinor={report.totalIncomeMinor}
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
            baseCurrency={report.baseCurrency}
            baseSymbol={report.baseSymbol}
            baseExponent={report.baseExponent}
            comparePrior={comparePrior}
            privacyMode={privacyMode}
            invertDeltaPolarity
            onDrilldownPath={onDrilldownPath}
          />
        </>
      )}

      {isLoading && !report && (
        <Panel className="px-4 py-8 text-center font-mono text-xs text-ink-muted">
          Computing Income Statement...
        </Panel>
      )}
    </div>
  );
}
