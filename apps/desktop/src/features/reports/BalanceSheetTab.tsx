import { CheckCircle2, XCircle } from "lucide-react";
import {
  AccountPathDisplay,
  Badge,
  Button,
  Input,
  Panel,
  PanelBody,
  PanelHeader,
} from "@/components/ui";
import type { BalanceSheetReport_Serialize, StatementLine_Serialize } from "@/lib/bindings";
import { cn } from "@/lib/cn";
import { formatMinorMoney } from "@/lib/format";

export interface BalanceSheetTabProps {
  report?: BalanceSheetReport_Serialize;
  isLoading: boolean;
  isError: boolean;
  errorMessage?: string;
  onRetry: () => void;
  asOfDate: string;
  onAsOfDateChange: (value: string) => void;
  privacyMode: boolean;
  onDrilldownPath: (accountPath: string) => void;
}

interface BalanceSectionProps {
  title: string;
  lines: readonly StatementLine_Serialize[];
  emptyText: string;
  totalLabel: string;
  totalMinor: number;
  baseCurrency: string;
  baseSymbol: string;
  baseExponent: number;
  privacyMode: boolean;
  onDrilldownPath: (accountPath: string) => void;
}

function BalanceSection({
  title,
  lines,
  emptyText,
  totalLabel,
  totalMinor,
  baseCurrency,
  baseSymbol,
  baseExponent,
  privacyMode,
  onDrilldownPath,
}: BalanceSectionProps) {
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
                <th className="px-3 py-2 text-right font-medium">Native</th>
                <th className="px-3 py-2 text-right font-medium">Base ({baseCurrency})</th>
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
                  </tr>
                );
              })}
              {lines.length === 0 && (
                <tr>
                  <td colSpan={3} className="px-3 py-4 text-center text-xs text-ink-muted">
                    {emptyText}
                  </td>
                </tr>
              )}
            </tbody>
            <tfoot>
              <tr className="border-t border-hairline-strong bg-canvas/50 font-medium">
                <td colSpan={2} className="px-3 py-2 text-ink">
                  {totalLabel}
                </td>
                <td className="px-3 py-2 text-right font-mono text-ink tabular-nums">
                  {formatMinorMoney(totalMinor, baseExponent, baseSymbol, {
                    privacyBlur: privacyMode,
                  })}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      </PanelBody>
    </Panel>
  );
}

/**
 * Multi-currency point-in-time Balance Sheet with virtual retained earnings,
 * current-year net income, currency translation adjustment, and `A = L + E` check.
 */
export function BalanceSheetTab({
  report,
  isLoading,
  isError,
  errorMessage,
  onRetry,
  asOfDate,
  onAsOfDateChange,
  privacyMode,
  onDrilldownPath,
}: BalanceSheetTabProps) {
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-hairline bg-surface px-4 py-3">
        <div className="flex flex-wrap items-end gap-3">
          <div className="space-y-1">
            <label
              htmlFor="balance-as-of-date"
              className="block font-mono text-[10px] uppercase tracking-wider text-ink-muted"
            >
              As of Date
            </label>
            <Input
              id="balance-as-of-date"
              type="date"
              inputSize="sm"
              mono
              value={asOfDate}
              onChange={(event) => onAsOfDateChange(event.target.value)}
            />
          </div>
          {report && (
            <div className="pb-1 font-mono text-[11px] text-ink-muted tabular-nums">
              Fiscal Year Start:{" "}
              <span className="text-ink-secondary">{report.fiscalYearStart}</span>
            </div>
          )}
        </div>

        {report && (
          <Badge tone={report.equationBalanced ? "positive" : "negative"} mono size="sm">
            {report.equationBalanced ? (
              <span className="inline-flex items-center gap-1">
                <CheckCircle2 aria-hidden="true" className="h-3.5 w-3.5" />
                <span>A = L + E ✓ Balanced</span>
              </span>
            ) : (
              <span className="inline-flex items-center gap-1">
                <XCircle aria-hidden="true" className="h-3.5 w-3.5" />
                <span>A ≠ L + E · Imbalance</span>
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
          <span>{errorMessage ?? "Failed to compute Balance Sheet."}</span>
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
                Total Assets
              </div>
              <div className="mt-1 font-mono text-base font-semibold text-accent tabular-nums">
                {formatMinorMoney(report.totalAssetsMinor, report.baseExponent, report.baseSymbol, {
                  privacyBlur: privacyMode,
                })}
              </div>
            </Panel>

            <Panel className="px-4 py-3">
              <div className="font-mono text-[10px] uppercase tracking-wider text-ink-muted">
                Total Liabilities
              </div>
              <div className="mt-1 font-mono text-base font-semibold text-warning tabular-nums">
                {formatMinorMoney(
                  report.totalLiabilitiesMinor,
                  report.baseExponent,
                  report.baseSymbol,
                  { privacyBlur: privacyMode },
                )}
              </div>
            </Panel>

            <Panel className="px-4 py-3">
              <div className="font-mono text-[10px] uppercase tracking-wider text-ink-muted">
                Total Liabilities & Equity
              </div>
              <div className="mt-1 font-mono text-base font-semibold text-ink tabular-nums">
                {formatMinorMoney(
                  report.totalLiabilitiesAndEquityMinor,
                  report.baseExponent,
                  report.baseSymbol,
                  { privacyBlur: privacyMode },
                )}
              </div>
            </Panel>
          </div>

          <BalanceSection
            title="Assets"
            lines={report.assetLines}
            emptyText="No posted Asset balances as of this date."
            totalLabel="Total Assets"
            totalMinor={report.totalAssetsMinor}
            baseCurrency={report.baseCurrency}
            baseSymbol={report.baseSymbol}
            baseExponent={report.baseExponent}
            privacyMode={privacyMode}
            onDrilldownPath={onDrilldownPath}
          />

          <BalanceSection
            title="Liabilities"
            lines={report.liabilityLines}
            emptyText="No posted Liability balances as of this date."
            totalLabel="Total Liabilities"
            totalMinor={report.totalLiabilitiesMinor}
            baseCurrency={report.baseCurrency}
            baseSymbol={report.baseSymbol}
            baseExponent={report.baseExponent}
            privacyMode={privacyMode}
            onDrilldownPath={onDrilldownPath}
          />

          <Panel>
            <PanelHeader
              title="Equity, Retained Earnings & FX Translation"
              actions={
                <span className="font-mono text-xs font-semibold text-ink tabular-nums">
                  {formatMinorMoney(
                    report.totalLiabilitiesAndEquityMinor - report.totalLiabilitiesMinor,
                    report.baseExponent,
                    report.baseSymbol,
                    { showSign: true, privacyBlur: privacyMode },
                  )}
                </span>
              }
            />
            <PanelBody compact>
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-hairline font-mono text-[10px] uppercase tracking-wider text-ink-muted">
                      <th className="px-3 py-2 font-medium">Line Item / Account</th>
                      <th className="px-3 py-2 text-right font-medium">
                        Amount ({report.baseCurrency})
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-hairline">
                    {report.equityLines.map((line) => (
                      <tr
                        key={line.path}
                        onClick={() => onDrilldownPath(line.path)}
                        className="cursor-pointer hover:bg-hover/60"
                      >
                        <td className="px-3 py-2">
                          <AccountPathDisplay path={line.path} />
                        </td>
                        <td className="px-3 py-2 text-right font-mono font-medium text-ink tabular-nums">
                          {formatMinorMoney(
                            line.baseMinor,
                            report.baseExponent,
                            report.baseSymbol,
                            {
                              showSign: true,
                              privacyBlur: privacyMode,
                            },
                          )}
                        </td>
                      </tr>
                    ))}
                    <tr className="bg-canvas/25">
                      <td className="px-3 py-2 text-ink-secondary">
                        Virtual Retained Earnings (Prior Fiscal Years)
                      </td>
                      <td className="px-3 py-2 text-right font-mono text-ink tabular-nums">
                        {formatMinorMoney(
                          report.retainedEarningsMinor,
                          report.baseExponent,
                          report.baseSymbol,
                          { showSign: true, privacyBlur: privacyMode },
                        )}
                      </td>
                    </tr>
                    <tr className="bg-canvas/25">
                      <td className="px-3 py-2 text-ink-secondary">
                        Current Period Net Income ({report.fiscalYearStart} .. {report.asOfDate})
                      </td>
                      <td
                        className={cn(
                          "px-3 py-2 text-right font-mono tabular-nums",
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
                    <tr className="bg-canvas/25">
                      <td className="px-3 py-2 text-ink-secondary">
                        Currency Translation Adjustment (Unrealized FX)
                      </td>
                      <td className="px-3 py-2 text-right font-mono text-ink-secondary tabular-nums">
                        {formatMinorMoney(
                          report.translationAdjustmentMinor,
                          report.baseExponent,
                          report.baseSymbol,
                          { showSign: true, privacyBlur: privacyMode },
                        )}
                      </td>
                    </tr>
                  </tbody>
                  <tfoot>
                    <tr className="border-t border-hairline-strong bg-canvas/50 font-medium">
                      <td className="px-3 py-2 text-ink">Total Liabilities & Equity</td>
                      <td className="px-3 py-2 text-right font-mono text-ink tabular-nums">
                        {formatMinorMoney(
                          report.totalLiabilitiesAndEquityMinor,
                          report.baseExponent,
                          report.baseSymbol,
                          { privacyBlur: privacyMode },
                        )}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </PanelBody>
          </Panel>
        </>
      )}

      {isLoading && !report && (
        <Panel className="px-4 py-8 text-center font-mono text-xs text-ink-muted">
          Computing Balance Sheet...
        </Panel>
      )}
    </div>
  );
}
