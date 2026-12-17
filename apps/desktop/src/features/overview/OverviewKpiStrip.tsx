import { Badge } from "@/components/ui";
import type { OverviewMetrics_Serialize } from "@/lib/bindings";
import { cn } from "@/lib/cn";
import { formatPercentageValue, getDeltaBadgeTone } from "@/lib/dates";
import { formatMinorMoney } from "@/lib/format";

export interface OverviewKpiStripProps {
  metrics: OverviewMetrics_Serialize | undefined;
  baseExponent: number;
  baseSymbol: string;
  privacyMode: boolean;
}

/**
 * Compact 5-card KPI row (`Net Worth`, `Period Inflow`, `Period Outflow`,
 * `Net Cashflow`, `Savings Rate`) sized for zero-scroll cockpit ergonomics.
 */
export function OverviewKpiStrip({
  metrics,
  baseExponent,
  baseSymbol,
  privacyMode,
}: OverviewKpiStripProps) {
  return (
    <section
      aria-label="Key financial metrics"
      className="grid shrink-0 grid-cols-2 gap-2.5 lg:grid-cols-5"
    >
      <div className="rounded-xs border border-hairline bg-surface px-3 py-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="font-mono text-[10px] uppercase tracking-[0.07em] text-ink-muted">
            Net Worth
          </span>
          {metrics?.netWorthDeltaPct && (
            <Badge
              tone={privacyMode ? "neutral" : getDeltaBadgeTone(metrics.netWorthDeltaPct)}
              mono
              size="xs"
            >
              {formatPercentageValue(metrics.netWorthDeltaPct, privacyMode)}
            </Badge>
          )}
        </div>
        <div className="mt-1 font-mono text-base font-semibold tracking-tight text-ink tabular-nums">
          {metrics
            ? formatMinorMoney(metrics.netWorthMinor, baseExponent, baseSymbol, {
                privacyBlur: privacyMode,
              })
            : "—"}
        </div>
        <div className="mt-0.5 truncate font-mono text-[10px] text-ink-muted tabular-nums">
          {metrics
            ? `Assets ${formatMinorMoney(metrics.totalAssetsMinor, baseExponent, baseSymbol, {
                privacyBlur: privacyMode,
              })}`
            : "Consolidated equity"}
        </div>
      </div>

      <div className="rounded-xs border border-hairline bg-surface px-3 py-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="font-mono text-[10px] uppercase tracking-[0.07em] text-ink-muted">
            Period Inflow
          </span>
          {metrics?.inflowDeltaPct && (
            <Badge
              tone={privacyMode ? "neutral" : getDeltaBadgeTone(metrics.inflowDeltaPct)}
              mono
              size="xs"
            >
              {formatPercentageValue(metrics.inflowDeltaPct, privacyMode)}
            </Badge>
          )}
        </div>
        <div className="mt-1 font-mono text-base font-semibold tracking-tight text-positive tabular-nums">
          {metrics
            ? formatMinorMoney(metrics.periodInflowMinor, baseExponent, baseSymbol, {
                privacyBlur: privacyMode,
              })
            : "—"}
        </div>
        <div className="mt-0.5 truncate font-mono text-[10px] text-ink-muted">
          Month-to-date income
        </div>
      </div>

      <div className="rounded-xs border border-hairline bg-surface px-3 py-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="font-mono text-[10px] uppercase tracking-[0.07em] text-ink-muted">
            Period Outflow
          </span>
          {metrics?.outflowDeltaPct && (
            <Badge
              tone={privacyMode ? "neutral" : getDeltaBadgeTone(metrics.outflowDeltaPct, true)}
              mono
              size="xs"
            >
              {formatPercentageValue(metrics.outflowDeltaPct, privacyMode)}
            </Badge>
          )}
        </div>
        <div className="mt-1 font-mono text-base font-semibold tracking-tight text-negative tabular-nums">
          {metrics
            ? formatMinorMoney(metrics.periodOutflowMinor, baseExponent, baseSymbol, {
                privacyBlur: privacyMode,
              })
            : "—"}
        </div>
        <div className="mt-0.5 truncate font-mono text-[10px] text-ink-muted">
          Month-to-date expenses
        </div>
      </div>

      <div className="rounded-xs border border-hairline bg-surface px-3 py-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="font-mono text-[10px] uppercase tracking-[0.07em] text-ink-muted">
            Net Cashflow
          </span>
        </div>
        <div
          className={cn(
            "mt-1 font-mono text-base font-semibold tracking-tight tabular-nums",
            !metrics || privacyMode
              ? "text-ink"
              : metrics.netCashflowMinor >= 0
                ? "text-positive"
                : "text-negative",
          )}
        >
          {metrics
            ? formatMinorMoney(metrics.netCashflowMinor, baseExponent, baseSymbol, {
                showSign: true,
                privacyBlur: privacyMode,
              })
            : "—"}
        </div>
        <div className="mt-0.5 truncate font-mono text-[10px] text-ink-muted">Inflow − Outflow</div>
      </div>

      <div className="col-span-2 rounded-xs border border-hairline bg-surface px-3 py-2.5 lg:col-span-1">
        <div className="flex items-center justify-between gap-2">
          <span className="font-mono text-[10px] uppercase tracking-[0.07em] text-ink-muted">
            Savings Rate
          </span>
        </div>
        <div className="mt-1 font-mono text-base font-semibold tracking-tight text-ink tabular-nums">
          {metrics ? formatPercentageValue(metrics.savingsRatePct, privacyMode) : "—"}
        </div>
        <div className="mt-0.5 truncate font-mono text-[10px] text-ink-muted">
          Net surplus / inflow
        </div>
      </div>
    </section>
  );
}
