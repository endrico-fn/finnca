import { AccountPathDisplay, Badge, Panel, PanelBody, PanelHeader } from "@/components/ui";
import type { CashFlowStatementReport_Serialize, PathBreakdownItem } from "@/lib/bindings";
import { cn } from "@/lib/cn";
import { formatDisplayDate, formatPercentageValue } from "@/lib/dates";
import { activateOnEnterOrSpace } from "@/lib/dom";
import { formatMinorMoney } from "@/lib/format";
import { useUiStore } from "@/stores/uiStore";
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
    <Panel className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <PanelHeader
        className="shrink-0"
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
      <PanelBody compact className="min-h-0 flex-1 overflow-y-auto">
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
                      <span className="text-label text-ink-muted">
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
                      className={cn(
                        "h-full origin-left rounded-none transition-transform duration-slow ease-enter",
                        barToneClass,
                      )}
                      style={{ transform: `scaleX(${(privacyMode ? 35 : widthPct) / 100})` }}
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

export function CashFlowTab({
  report,
  isLoading,
  isError,
  errorMessage,
  onRetry,
  privacyMode,
  onDrilldownPath,
}: CashFlowTabProps) {
  const dateFormat = useUiStore((state) => state.dateFormat);
  const cashRetention =
    report && report.totalInflowMinor > 0
      ? computeShareRatio(report.netCashChangeMinor, report.totalInflowMinor, privacyMode)
      : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-[var(--space-section-gap)]">
      {isError && (
        <ReportErrorAlert
          message={errorMessage ?? "Failed to compute Cash Flow Statement."}
          onRetry={onRetry}
        />
      )}

      {report && (
        <>
          <div className="grid shrink-0 grid-cols-2 gap-[var(--space-section-gap)] lg:grid-cols-4">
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
              subtitle={`${formatDisplayDate(report.dateFrom, dateFormat)} → ${formatDisplayDate(report.dateTo, dateFormat)}`}
            />

            <ReportKpiCard
              label="Cash Retention"
              value={cashRetention?.label ?? "—"}
              valueClassName={
                privacyMode || !cashRetention || cashRetention.pct === null
                  ? "text-ink"
                  : cashRetention.pct >= 0
                    ? "text-accent"
                    : "text-negative"
              }
              subtitle="Net change / total inflows"
            />
          </div>

          <Panel className="shrink-0">
            <PanelBody compact className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
              <div>
                <div className="font-mono text-caption uppercase tracking-wider text-ink-muted">
                  Beginning Cash
                </div>
                <div className="mt-0.5 font-mono text-xs font-medium text-ink tabular-nums">
                  {formatMinorMoney(
                    report.beginningCashMinor,
                    report.baseExponent,
                    report.baseSymbol,
                    { privacyBlur: privacyMode },
                  )}
                </div>
              </div>
              <div>
                <div className="font-mono text-caption uppercase tracking-wider text-ink-muted">
                  Operating Net
                </div>
                <div
                  className={cn(
                    "mt-0.5 font-mono text-xs font-medium tabular-nums",
                    privacyMode
                      ? "text-ink"
                      : report.operatingNetMinor >= 0
                        ? "text-positive"
                        : "text-negative",
                  )}
                >
                  {formatMinorMoney(
                    report.operatingNetMinor,
                    report.baseExponent,
                    report.baseSymbol,
                    { showSign: true, privacyBlur: privacyMode },
                  )}
                </div>
              </div>
              <div>
                <div className="font-mono text-caption uppercase tracking-wider text-ink-muted">
                  Investing Net
                </div>
                <div
                  className={cn(
                    "mt-0.5 font-mono text-xs font-medium tabular-nums",
                    privacyMode
                      ? "text-ink"
                      : report.investingNetMinor >= 0
                        ? "text-positive"
                        : "text-negative",
                  )}
                >
                  {formatMinorMoney(
                    report.investingNetMinor,
                    report.baseExponent,
                    report.baseSymbol,
                    { showSign: true, privacyBlur: privacyMode },
                  )}
                </div>
              </div>
              <div>
                <div className="font-mono text-caption uppercase tracking-wider text-ink-muted">
                  Financing Net
                </div>
                <div
                  className={cn(
                    "mt-0.5 font-mono text-xs font-medium tabular-nums",
                    privacyMode
                      ? "text-ink"
                      : report.financingNetMinor >= 0
                        ? "text-positive"
                        : "text-negative",
                  )}
                >
                  {formatMinorMoney(
                    report.financingNetMinor,
                    report.baseExponent,
                    report.baseSymbol,
                    { showSign: true, privacyBlur: privacyMode },
                  )}
                </div>
              </div>
              <div>
                <div className="font-mono text-caption uppercase tracking-wider text-ink-muted">
                  FX Effect
                </div>
                <div className="mt-0.5 font-mono text-xs font-medium text-ink-secondary tabular-nums">
                  {formatMinorMoney(report.fxEffectMinor, report.baseExponent, report.baseSymbol, {
                    showSign: true,
                    privacyBlur: privacyMode,
                  })}
                </div>
              </div>
              <div>
                <div className="font-mono text-caption uppercase tracking-wider text-ink-muted">
                  Ending Cash
                </div>
                <div className="mt-0.5 font-mono text-xs font-semibold text-accent tabular-nums">
                  {formatMinorMoney(
                    report.endingCashMinor,
                    report.baseExponent,
                    report.baseSymbol,
                    { privacyBlur: privacyMode },
                  )}
                </div>
              </div>
            </PanelBody>
          </Panel>

          <div className="grid min-h-0 flex-1 grid-cols-1 gap-[var(--space-section-gap)] lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
            <Panel className="flex h-full min-h-0 flex-col overflow-hidden">
              <PanelHeader
                className="shrink-0"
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

              <div className="min-h-0 flex-1 overflow-auto">
                <table className="w-full border-collapse text-left text-xs">
                  <thead className="sticky top-0 z-[var(--z-sticky)] bg-elevated">
                    <tr className="border-b border-hairline font-mono text-caption uppercase tracking-wider text-ink-muted">
                      <th className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] font-medium">
                        Account Path
                      </th>
                      <th className="w-36 px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right font-medium">
                        Native Movement
                      </th>
                      <th className="w-40 px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right font-medium">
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
                          tabIndex={0}
                          onKeyDown={activateOnEnterOrSpace(() => onDrilldownPath(line.path))}
                          onClick={() => onDrilldownPath(line.path)}
                          className="cursor-pointer transition-colors hover:bg-hover/60"
                        >
                          <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)]">
                            <AccountPathDisplay path={line.path} />
                          </td>
                          <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right font-mono text-label text-ink-muted tabular-nums">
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
                              "px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right font-mono font-medium tabular-nums",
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
                        <td colSpan={3} className="px-4 py-10 text-center text-xs text-ink-muted">
                          No Asset account cash movements recorded in this period.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>

              <div className="flex shrink-0 items-center justify-between border-t border-hairline-strong bg-canvas/70 px-4 py-2 text-xs font-medium">
                <span className="text-ink">Total Net Cash Change</span>
                <span
                  className={cn(
                    "font-mono tabular-nums",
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
              </div>
            </Panel>

            <div className="flex min-h-0 flex-col gap-[var(--space-section-gap)]">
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
          </div>
        </>
      )}

      {isLoading && !report && <ReportLoadingState label="Computing Cash Flow Statement..." />}
    </div>
  );
}
