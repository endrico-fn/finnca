import { AccountPathDisplay, Button, Input, Panel, PanelBody, PanelHeader } from "@/components/ui";
import type { CashFlowStatementReport_Serialize, PathBreakdownItem } from "@/lib/bindings";
import { cn } from "@/lib/cn";
import { formatPercentageValue } from "@/lib/dates";
import { formatMinorMoney } from "@/lib/format";

export interface CashFlowTabProps {
  report?: CashFlowStatementReport_Serialize;
  isLoading: boolean;
  isError: boolean;
  errorMessage?: string;
  onRetry: () => void;
  dateFrom: string;
  dateTo: string;
  onDateFromChange: (value: string) => void;
  onDateToChange: (value: string) => void;
  onApplyPreset: (preset: "MTD" | "QTD" | "YTD") => void;
  privacyMode: boolean;
  onDrilldownPath: (accountPath: string) => void;
}

interface BreakdownPanelProps {
  title: string;
  emptyText: string;
  items: readonly PathBreakdownItem[];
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
  barToneClass,
  baseExponent,
  baseSymbol,
  privacyMode,
  onDrilldownPath,
}: BreakdownPanelProps) {
  return (
    <Panel>
      <PanelHeader title={title} />
      <PanelBody compact>
        {items.length > 0 ? (
          <div className="space-y-2.5">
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
                  className="block w-full rounded-sm border border-transparent px-2 py-1.5 text-left transition-colors hover:border-hairline hover:bg-hover/60 cursor-pointer"
                >
                  <div className="flex items-center justify-between gap-2">
                    <AccountPathDisplay path={item.pathPrefix} className="min-w-0 flex-1" />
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
                  <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-canvas">
                    <div
                      className={cn("h-full rounded-full transition-all", barToneClass)}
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
 * Direct Cash Flow Statement showing cash account net movements and inflow/outflow categories.
 */
export function CashFlowTab({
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
  privacyMode,
  onDrilldownPath,
}: CashFlowTabProps) {
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3 rounded-md border border-hairline bg-surface px-4 py-3">
        <div className="flex flex-wrap items-end gap-3">
          <div className="space-y-1">
            <label
              htmlFor="cashflow-date-from"
              className="block font-mono text-[10px] uppercase tracking-wider text-ink-muted"
            >
              From Date
            </label>
            <Input
              id="cashflow-date-from"
              type="date"
              inputSize="sm"
              mono
              value={dateFrom}
              onChange={(event) => onDateFromChange(event.target.value)}
            />
          </div>
          <div className="space-y-1">
            <label
              htmlFor="cashflow-date-to"
              className="block font-mono text-[10px] uppercase tracking-wider text-ink-muted"
            >
              To Date
            </label>
            <Input
              id="cashflow-date-to"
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
      </div>

      {isError && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-sm border border-negative-border bg-negative-subtle px-3.5 py-2.5 text-xs text-negative"
        >
          <span>{errorMessage ?? "Failed to compute Cash Flow Statement."}</span>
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
                Total Cash Inflows
              </div>
              <div className="mt-1 font-mono text-base font-semibold text-positive tabular-nums">
                {formatMinorMoney(report.totalInflowMinor, report.baseExponent, report.baseSymbol, {
                  privacyBlur: privacyMode,
                })}
              </div>
            </Panel>

            <Panel className="px-4 py-3">
              <div className="font-mono text-[10px] uppercase tracking-wider text-ink-muted">
                Total Cash Outflows
              </div>
              <div className="mt-1 font-mono text-base font-semibold text-negative tabular-nums">
                {formatMinorMoney(
                  report.totalOutflowMinor,
                  report.baseExponent,
                  report.baseSymbol,
                  { privacyBlur: privacyMode },
                )}
              </div>
            </Panel>

            <Panel className="px-4 py-3">
              <div className="font-mono text-[10px] uppercase tracking-wider text-ink-muted">
                Net Cash Change
              </div>
              <div
                className={cn(
                  "mt-1 font-mono text-base font-semibold tabular-nums",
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
              </div>
            </Panel>
          </div>

          <Panel>
            <PanelHeader title="Cash & Asset Accounts Net Movement" />
            <PanelBody compact>
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-hairline font-mono text-[10px] uppercase tracking-wider text-ink-muted">
                      <th className="px-3 py-2 font-medium">Account Path</th>
                      <th className="px-3 py-2 text-right font-medium">Native Movement</th>
                      <th className="px-3 py-2 text-right font-medium">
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
                                  { showSign: true, privacyBlur: privacyMode },
                                )
                              : "—"}
                          </td>
                          <td
                            className={cn(
                              "px-3 py-2 text-right font-mono font-medium tabular-nums",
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
                              { showSign: true, privacyBlur: privacyMode },
                            )}
                          </td>
                        </tr>
                      );
                    })}
                    {report.cashAccountLines.length === 0 && (
                      <tr>
                        <td colSpan={3} className="px-3 py-5 text-center text-xs text-ink-muted">
                          No Asset account cash movements recorded in this period.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </PanelBody>
          </Panel>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <BreakdownPanel
              title="Inflow Category Breakdown"
              emptyText="No external cash inflows in this period."
              items={report.inflowCategories}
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
              barToneClass="bg-negative"
              baseExponent={report.baseExponent}
              baseSymbol={report.baseSymbol}
              privacyMode={privacyMode}
              onDrilldownPath={onDrilldownPath}
            />
          </div>
        </>
      )}

      {isLoading && !report && (
        <Panel className="px-4 py-8 text-center font-mono text-xs text-ink-muted">
          Computing Cash Flow Statement...
        </Panel>
      )}
    </div>
  );
}
