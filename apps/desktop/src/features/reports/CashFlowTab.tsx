import { AccountPathDisplay, Badge, Panel, PanelBody, PanelHeader } from "@/components/ui";
import type { CashFlowStatementReport_Serialize, PathBreakdownItem } from "@/lib/bindings";
import { cn } from "@/lib/cn";
import { formatPercentageValue } from "@/lib/dates";
import { formatMinorMoney } from "@/lib/format";
import {
  computeShareRatio,
  ReportErrorAlert,
  ReportKpiCard,
  ReportLoadingState,
} from "./ReportPrimitives";

export interface CashFlowTabProps {
  report?: CashFlowStatementReport_Serialize;
  isLoading: boolean;
  isError: boolean;
  errorMessage?: string;
  onRetry: () => void;
  privacyMode: boolean;
  onDrilldownPath: (accountPath: string) => void;
}

interface BreakdownPanelProps {
  title: string;
  emptyText: string;
  items: readonly PathBreakdownItem[];
  totalMinor: number;
  barToneClass: string;
  baseExponent: number;
  baseSymbol: string;
  privacyMode: boolean;
  onDrilldownPath: (accountPath: string) => void;
}

function BreakdownPanel({
  title,
  emptyText,
  items,
  totalMinor,
  barToneClass,
  baseExponent,
  baseSymbol,
  privacyMode,
  onDrilldownPath,
}: BreakdownPanelProps) {
  return (
    <Panel className="overflow-hidden">
      <PanelHeader
        title={
          <span className="inline-flex items-center gap-2">
            <span>{title}</span>
            <Badge tone="neutral" mono size="xs">
              {items.length}
            </Badge>
          </span>
        }
        actions={
          <span className="font-mono text-xs font-semibold text-ink tabular-nums">
            {formatMinorMoney(totalMinor, baseExponent, baseSymbol, { privacyBlur: privacyMode })}
          </span>
        }
      />
      <PanelBody compact>
        {items.length > 0 ? (
          <div className="space-y-2">
            {items.map((item) => {
              const numericShare = Number(item.sharePct);
              const widthPct = Number.isFinite(numericShare)
                ? Math.max(2, Math.min(100, numericShare))
                : 0;
              return (
                <button
                  key={item.pathPrefix}
                  type="button"
                  onClick={() => onDrilldownPath(item.pathPrefix)}
                  className="block w-full rounded-xs border border-transparent px-2 py-1.5 text-left transition-colors hover:border-hairline hover:bg-hover/60 cursor-pointer"
                >
                  <div className="flex items-center justify-between gap-2">
                    <AccountPathDisplay path={item.pathPrefix} compact className="min-w-0 flex-1" />
                    <div className="flex shrink-0 items-center gap-2 font-mono text-xs tabular-nums">
                      <span className="text-[11px] text-ink-muted">
                        {formatPercentageValue(item.sharePct, privacyMode)}
                      </span>
                      <span className="font-medium text-ink">
                        {formatMinorMoney(item.amountMinor, baseExponent, baseSymbol, {
                          privacyBlur: privacyMode,
                        })}
                      </span>
                    </div>
                  </div>
                  <div className="mt-1.5 h-1 w-full overflow-hidden rounded-xs bg-canvas">
                    <div
                      className={cn("h-full rounded-none transition-all", barToneClass)}
                      style={{ width: `${privacyMode ? 35 : widthPct}%` }}
                    />
                  </div>
                </button>
              );
            })}
          </div>
        ) : (
          <div className="py-6 text-center text-xs text-ink-muted">{emptyText}</div>
        )}
      </PanelBody>
    </Panel>
  );
}

/**
 * Direct Cash Flow Statement showing cash account net movements, retention ratio,
 * and categorized inflow/outflow breakdowns.
 */
export function CashFlowTab({
  report,
  isLoading,
  isError,
  errorMessage,
  onRetry,
  privacyMode,
  onDrilldownPath,
}: CashFlowTabProps) {
  const cashRetention = report
    ? computeShareRatio(report.netCashChangeMinor, report.totalInflowMinor, privacyMode)
    : null;

  return (
    <div className="space-y-3.5">
      {isError && (
        <ReportErrorAlert
          message={errorMessage ?? "Failed to compute Cash Flow Statement."}
          onRetry={onRetry}
        />
      )}

      {report && (
        <>
          <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
            <ReportKpiCard
              label="Total Cash Inflows"
              value={formatMinorMoney(
                report.totalInflowMinor,
                report.baseExponent,
                report.baseSymbol,
                { privacyBlur: privacyMode },
              )}
              valueClassName="text-positive"
              subtitle={`${report.inflowCategories.length} inflow ${report.inflowCategories.length === 1 ? "category" : "categories"}`}
            />

            <ReportKpiCard
              label="Total Cash Outflows"
              value={formatMinorMoney(
                report.totalOutflowMinor,
                report.baseExponent,
                report.baseSymbol,
                { privacyBlur: privacyMode },
              )}
              valueClassName="text-negative"
              subtitle={`${report.outflowCategories.length} outflow ${report.outflowCategories.length === 1 ? "category" : "categories"}`}
            />

            <ReportKpiCard
              label="Net Cash Change"
              value={formatMinorMoney(
                report.netCashChangeMinor,
                report.baseExponent,
                report.baseSymbol,
                { showSign: true, privacyBlur: privacyMode },
              )}
              valueClassName={
                privacyMode
                  ? "text-ink"
                  : report.netCashChangeMinor >= 0
                    ? "text-positive"
                    : "text-negative"
              }
              subtitle={`${report.dateFrom} → ${report.dateTo}`}
            />

            <ReportKpiCard
              label="Cash Retention"
              value={cashRetention?.label ?? "—"}
              valueClassName={
                privacyMode || cashRetention?.pct === null
                  ? "text-ink"
                  : (cashRetention?.pct ?? 0) >= 0
                    ? "text-accent"
                    : "text-negative"
              }
              subtitle="Net change / total inflows"
            />
          </div>

          <Panel className="overflow-hidden">
            <PanelHeader
              title={
                <span className="inline-flex items-center gap-2">
                  <span>Cash & Asset Accounts Net Movement</span>
                  <Badge tone="neutral" mono size="xs">
                    {report.cashAccountLines.length}
                  </Badge>
                </span>
              }
              actions={
                <span
                  className={cn(
                    "font-mono text-xs font-semibold tabular-nums",
                    privacyMode
                      ? "text-ink"
                      : report.netCashChangeMinor >= 0
                        ? "text-positive"
                        : "text-negative",
                  )}
                >
                  {formatMinorMoney(
                    report.netCashChangeMinor,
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
                    <th className="px-4 py-2 font-medium">Account Path</th>
                    <th className="w-36 px-3 py-2 text-right font-medium">Native Movement</th>
                    <th className="w-40 px-4 py-2 text-right font-medium">
                      Base ({report.baseCurrency})
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-hairline">
                  {report.cashAccountLines.map((line) => {
                    const showNative =
                      line.nativeCurrency &&
                      line.nativeCurrency !== report.baseCurrency &&
                      line.nativeMinor !== null &&
                      line.nativeExponent !== null &&
                      line.nativeSymbol !== null;

                    return (
                      <tr
                        key={line.path}
                        onClick={() => onDrilldownPath(line.path)}
                        className="cursor-pointer transition-colors hover:bg-hover/60"
                      >
                        <td className="px-4 py-2">
                          <AccountPathDisplay path={line.path} />
                        </td>
                        <td className="px-3 py-2 text-right font-mono text-[11px] text-ink-muted tabular-nums">
                          {showNative &&
                          line.nativeMinor !== null &&
                          line.nativeExponent !== null &&
                          line.nativeSymbol !== null
                            ? formatMinorMoney(
                                line.nativeMinor,
                                line.nativeExponent,
                                line.nativeSymbol,
                                { showSign: true, privacyBlur: privacyMode },
                              )
                            : "—"}
                        </td>
                        <td
                          className={cn(
                            "px-4 py-2 text-right font-mono font-medium tabular-nums",
                            privacyMode
                              ? "text-ink-muted"
                              : line.baseMinor >= 0
                                ? "text-positive"
                                : "text-negative",
                          )}
                        >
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
                    );
                  })}
                  {report.cashAccountLines.length === 0 && (
                    <tr>
                      <td colSpan={3} className="px-4 py-5 text-center text-xs text-ink-muted">
                        No Asset account cash movements recorded in this period.
                      </td>
                    </tr>
                  )}
                </tbody>
                <tfoot>
                  <tr className="border-t border-hairline-strong bg-canvas/55 font-medium">
                    <td colSpan={2} className="px-4 py-2 text-ink">
                      Total Net Cash Change
                    </td>
                    <td
                      className={cn(
                        "px-4 py-2 text-right font-mono tabular-nums",
                        privacyMode
                          ? "text-ink"
                          : report.netCashChangeMinor >= 0
                            ? "text-positive"
                            : "text-negative",
                      )}
                    >
                      {formatMinorMoney(
                        report.netCashChangeMinor,
                        report.baseExponent,
                        report.baseSymbol,
                        { showSign: true, privacyBlur: privacyMode },
                      )}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </Panel>

          <div className="grid grid-cols-1 gap-3.5 lg:grid-cols-2">
            <BreakdownPanel
              title="Inflow Category Breakdown"
              emptyText="No external cash inflows in this period."
              items={report.inflowCategories}
              totalMinor={report.totalInflowMinor}
              barToneClass="bg-positive"
              baseExponent={report.baseExponent}
              baseSymbol={report.baseSymbol}
              privacyMode={privacyMode}
              onDrilldownPath={onDrilldownPath}
            />

            <BreakdownPanel
              title="Outflow Category Breakdown"
              emptyText="No external cash outflows in this period."
              items={report.outflowCategories}
              totalMinor={report.totalOutflowMinor}
              barToneClass="bg-negative"
              baseExponent={report.baseExponent}
              baseSymbol={report.baseSymbol}
              privacyMode={privacyMode}
              onDrilldownPath={onDrilldownPath}
            />
          </div>
        </>
      )}

      {isLoading && !report && <ReportLoadingState label="Computing Cash Flow Statement..." />}
    </div>
  );
}
