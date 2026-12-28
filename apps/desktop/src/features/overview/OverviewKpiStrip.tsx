import { Badge, KpiCard } from "@/components/ui";
import type { OverviewMetrics_Serialize, TimeRange } from "@/lib/bindings";
import { formatPercentageValue, getDeltaBadgeTone } from "@/lib/dates";
import { formatMinorMoney } from "@/lib/format";

export interface OverviewKpiStripProps {
  metrics: OverviewMetrics_Serialize | undefined;
  timeRange?: TimeRange;
  baseExponent: number;
  baseSymbol: string;
  privacyMode: boolean;
}

const RANGE_SUBTITLE_PREFIX: Record<TimeRange, string> = {
  OneMonth: "1-month",
  ThreeMonths: "3-month",
  SixMonths: "6-month",
  YearToDate: "Year-to-date",
  OneYear: "1-year",
  All: "All-time",
};

export function OverviewKpiStrip({
  metrics,
  timeRange,
  baseExponent,
  baseSymbol,
  privacyMode,
}: OverviewKpiStripProps) {
  const periodPrefix = timeRange ? RANGE_SUBTITLE_PREFIX[timeRange] : "Period";
  const netCashflowTone =
    !metrics || privacyMode
      ? "text-ink"
      : metrics.netCashflowMinor >= 0
        ? "text-positive"
        : "text-negative";

  return (
    <section
      aria-label="Key financial metrics"
      className="grid shrink-0 grid-cols-2 gap-[var(--space-section-gap)] lg:grid-cols-5"
    >
      <KpiCard
        label="Net Worth"
        value={
          metrics
            ? formatMinorMoney(metrics.netWorthMinor, baseExponent, baseSymbol, {
                privacyBlur: privacyMode,
              })
            : "—"
        }
        subtitle={
          metrics
            ? `Assets ${formatMinorMoney(metrics.totalAssetsMinor, baseExponent, baseSymbol, {
                privacyBlur: privacyMode,
              })}`
            : "Consolidated equity"
        }
        badge={
          metrics?.netWorthDeltaPct ? (
            <Badge
              tone={privacyMode ? "neutral" : getDeltaBadgeTone(metrics.netWorthDeltaPct)}
              mono
              size="xs"
            >
              {formatPercentageValue(metrics.netWorthDeltaPct, privacyMode)}
            </Badge>
          ) : undefined
        }
      />

      <KpiCard
        label="Period Inflow"
        value={
          metrics
            ? formatMinorMoney(metrics.periodInflowMinor, baseExponent, baseSymbol, {
                privacyBlur: privacyMode,
              })
            : "—"
        }
        valueClassName="text-positive"
        subtitle={`${periodPrefix} income`}
        badge={
          metrics?.inflowDeltaPct ? (
            <Badge
              tone={privacyMode ? "neutral" : getDeltaBadgeTone(metrics.inflowDeltaPct)}
              mono
              size="xs"
            >
              {formatPercentageValue(metrics.inflowDeltaPct, privacyMode)}
            </Badge>
          ) : undefined
        }
      />

      <KpiCard
        label="Period Outflow"
        value={
          metrics
            ? formatMinorMoney(metrics.periodOutflowMinor, baseExponent, baseSymbol, {
                privacyBlur: privacyMode,
              })
            : "—"
        }
        valueClassName="text-negative"
        subtitle={`${periodPrefix} expenses`}
        badge={
          metrics?.outflowDeltaPct ? (
            <Badge
              tone={privacyMode ? "neutral" : getDeltaBadgeTone(metrics.outflowDeltaPct, true)}
              mono
              size="xs"
            >
              {formatPercentageValue(metrics.outflowDeltaPct, privacyMode)}
            </Badge>
          ) : undefined
        }
      />

      <KpiCard
        label="Net Cashflow"
        value={
          metrics
            ? formatMinorMoney(metrics.netCashflowMinor, baseExponent, baseSymbol, {
                showSign: true,
                privacyBlur: privacyMode,
              })
            : "—"
        }
        valueClassName={netCashflowTone}
        subtitle="Inflow − Outflow"
      />

      <KpiCard
        label="Savings Rate"
        value={metrics ? formatPercentageValue(metrics.savingsRatePct, privacyMode) : "—"}
        subtitle="Net surplus / inflow"
        className="col-span-2 lg:col-span-1"
      />
    </section>
  );
}
