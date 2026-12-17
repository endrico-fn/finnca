import { CheckCircle2, XCircle } from "lucide-react";
import { AccountPathDisplay, Badge, Panel, PanelHeader } from "@/components/ui";
import type { BalanceSheetReport_Serialize, StatementLine_Serialize } from "@/lib/bindings";
import { cn } from "@/lib/cn";
import { formatMinorMoney } from "@/lib/format";
import {
  computeShareRatio,
  ReportErrorAlert,
  ReportKpiCard,
  ReportLoadingState,
} from "./ReportPrimitives";

export interface BalanceSheetTabProps {
  report?: BalanceSheetReport_Serialize;
  isLoading: boolean;
  isError: boolean;
  errorMessage?: string;
  onRetry: () => void;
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
              <th className="w-20 px-2.5 py-2 text-right font-medium">Share</th>
              <th className="w-28 px-2.5 py-2 text-right font-medium">Native</th>
              <th className="w-32 px-4 py-2 text-right font-medium">Base ({baseCurrency})</th>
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

              return (
                <tr
                  key={line.path}
                  onClick={() => onDrilldownPath(line.path)}
                  className="cursor-pointer transition-colors hover:bg-hover/60"
                >
                  <td className="px-4 py-2">
                    <AccountPathDisplay path={line.path} compact />
                  </td>
                  <td className="px-2.5 py-2 text-right font-mono text-[11px] text-ink-muted tabular-nums">
                    {share.label}
                  </td>
                  <td className="px-2.5 py-2 text-right font-mono text-[11px] text-ink-muted tabular-nums">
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
                </tr>
              );
            })}
            {lines.length === 0 && (
              <tr>
                <td colSpan={4} className="px-4 py-5 text-center text-xs text-ink-muted">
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
            </tr>
          </tfoot>
        </table>
      </div>
    </Panel>
  );
}

/**
 * Multi-currency point-in-time Balance Sheet laid out side-by-side
 * (`Assets | Liabilities & Equity`) with virtual retained earnings,
 * current-year net income, currency translation adjustment, and `A = L + E` verification.
 */
export function BalanceSheetTab({
  report,
  isLoading,
  isError,
  errorMessage,
  onRetry,
  privacyMode,
  onDrilldownPath,
}: BalanceSheetTabProps) {
  const totalEquityAllMinor = report
    ? report.totalLiabilitiesAndEquityMinor - report.totalLiabilitiesMinor
    : 0;
  const debtToAsset = report
    ? computeShareRatio(report.totalLiabilitiesMinor, report.totalAssetsMinor, privacyMode)
    : null;

  return (
    <div className="space-y-3.5">
      {isError && (
        <ReportErrorAlert
          message={errorMessage ?? "Failed to compute Balance Sheet."}
          onRetry={onRetry}
        />
      )}

      {report && (
        <>
          <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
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
                debtToAsset?.label !== "—"
                  ? `Debt-to-Asset ${debtToAsset?.label}`
                  : `${report.liabilityLines.length} obligations`
              }
            />

            <ReportKpiCard
              label="Total Equity"
              value={formatMinorMoney(totalEquityAllMinor, report.baseExponent, report.baseSymbol, {
                showSign: true,
                privacyBlur: privacyMode,
              })}
              subtitle={`FY Start: ${report.fiscalYearStart}`}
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
              subtitle={`As of ${report.asOfDate}`}
            />
          </div>

          {/* Classic Side-by-Side Accounting Layout: Assets | Liabilities + Equity */}
          <div className="grid grid-cols-1 items-start gap-3.5 lg:grid-cols-2">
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

            <div className="space-y-3.5">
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

              <Panel className="overflow-hidden">
                <PanelHeader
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
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-hairline bg-elevated/45 font-mono text-[10px] uppercase tracking-wider text-ink-muted">
                        <th className="px-4 py-2 font-medium">Line Item / Account</th>
                        <th className="w-36 px-4 py-2 text-right font-medium">
                          Amount ({report.baseCurrency})
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-hairline">
                      {report.equityLines.map((line) => (
                        <tr
                          key={line.path}
                          onClick={() => onDrilldownPath(line.path)}
                          className="cursor-pointer transition-colors hover:bg-hover/60"
                        >
                          <td className="px-4 py-2">
                            <AccountPathDisplay path={line.path} compact />
                          </td>
                          <td className="px-4 py-2 text-right font-mono font-medium text-ink tabular-nums">
                            {formatMinorMoney(
                              line.baseMinor,
                              report.baseExponent,
                              report.baseSymbol,
                              { showSign: true, privacyBlur: privacyMode },
                            )}
                          </td>
                        </tr>
                      ))}
                      <tr className="bg-canvas/25">
                        <td className="px-4 py-2 text-ink-secondary">
                          Virtual Retained Earnings (Prior Fiscal Years)
                        </td>
                        <td className="px-4 py-2 text-right font-mono text-ink tabular-nums">
                          {formatMinorMoney(
                            report.retainedEarningsMinor,
                            report.baseExponent,
                            report.baseSymbol,
                            { showSign: true, privacyBlur: privacyMode },
                          )}
                        </td>
                      </tr>
                      <tr className="bg-canvas/25">
                        <td className="px-4 py-2 text-ink-secondary">
                          Current Period Net Income ({report.fiscalYearStart} .. {report.asOfDate})
                        </td>
                        <td
                          className={cn(
                            "px-4 py-2 text-right font-mono tabular-nums",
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
                        <td className="px-4 py-2 text-ink-secondary">
                          Currency Translation Adjustment (Unrealized FX)
                        </td>
                        <td className="px-4 py-2 text-right font-mono text-ink-secondary tabular-nums">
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
                      <tr className="border-t border-hairline-strong bg-canvas/55 font-medium">
                        <td className="px-4 py-2 text-ink">Total Liabilities & Equity</td>
                        <td className="px-4 py-2 text-right font-mono text-ink tabular-nums">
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
              </Panel>
            </div>
          </div>
        </>
      )}

      {isLoading && !report && <ReportLoadingState label="Computing Balance Sheet..." />}
    </div>
  );
}
