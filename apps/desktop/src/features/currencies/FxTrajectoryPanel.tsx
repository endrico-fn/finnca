import { X } from "lucide-react";
import { useMemo } from "react";
import {
  Badge,
  Button,
  FinncaChart,
  type FinncaChartOption,
  Panel,
  PanelBody,
  PanelHeader,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui";
import type { CurrencyDef, FxRateRecord } from "@/lib/bindings";
import {
  buildChartTooltipStyle,
  escapeChartHtml,
  getFinncaChartTheme,
  withAlpha,
} from "@/lib/chartTheme";

export const ALL_PAIR_SENTINEL = "__ALL__";

function selectTrendPair(
  rates: readonly FxRateRecord[],
  fromFilter: string,
  toFilter: string,
  baseCurrency: string,
): { from: string; to: string; points: FxRateRecord[] } | null {
  if (rates.length === 0) {
    return null;
  }

  let targetFrom = fromFilter !== ALL_PAIR_SENTINEL ? fromFilter : "";
  let targetTo = toFilter !== ALL_PAIR_SENTINEL ? toFilter : "";

  if (!targetFrom && !targetTo) {
    const first = rates[0];
    if (!first) {
      return null;
    }
    targetFrom = first.fromCurrency;
    targetTo = first.toCurrency;
  } else if (targetFrom && !targetTo) {
    const matchToBase = rates.find(
      (item) => item.fromCurrency === targetFrom && item.toCurrency === baseCurrency,
    );
    const fallback = rates.find((item) => item.fromCurrency === targetFrom);
    targetTo = (matchToBase ?? fallback)?.toCurrency ?? "";
  } else if (!targetFrom && targetTo) {
    const fallback = rates.find((item) => item.toCurrency === targetTo);
    targetFrom = fallback?.fromCurrency ?? "";
  }

  if (!targetFrom || !targetTo) {
    return null;
  }

  const matching = rates
    .filter((item) => item.fromCurrency === targetFrom && item.toCurrency === targetTo)
    .slice()
    .sort((a, b) => a.observedAt.localeCompare(b.observedAt) || a.id.localeCompare(b.id));

  return { from: targetFrom, to: targetTo, points: matching };
}

export interface FxTrajectoryPanelProps {
  fxRates: readonly FxRateRecord[];
  activeCurrencies: readonly CurrencyDef[];
  fromFilter: string;
  toFilter: string;
  effectiveBaseCurrency: string;
  isLoading: boolean;
  onFromFilterChange: (value: string) => void;
  onToFilterChange: (value: string) => void;
  onClearPairFilter: () => void;
}

export function FxTrajectoryPanel({
  fxRates,
  activeCurrencies,
  fromFilter,
  toFilter,
  effectiveBaseCurrency,
  isLoading,
  onFromFilterChange,
  onToFilterChange,
  onClearPairFilter,
}: FxTrajectoryPanelProps) {
  const trendSeries = useMemo(
    () => selectTrendPair(fxRates, fromFilter, toFilter, effectiveBaseCurrency),
    [fxRates, fromFilter, toFilter, effectiveBaseCurrency],
  );

  const fxTrendOption = useMemo<FinncaChartOption>(() => {
    const theme = getFinncaChartTheme();
    const points = trendSeries?.points ?? [];
    const dates = points.map((item) => item.observedAt);
    const values = points.map((item) => {
      const parsed = Number(item.rateDecimal);
      return Number.isFinite(parsed) ? parsed : 0;
    });

    return {
      animationDuration: 220,
      grid: { top: 18, right: 16, bottom: 26, left: 64, containLabel: true },
      tooltip: {
        ...buildChartTooltipStyle(theme),
        trigger: "axis",
        axisPointer: {
          type: "line",
          lineStyle: { color: theme.hairlineStrong, type: "dashed" },
        },
        formatter: (params: unknown) => {
          const arr = Array.isArray(params) ? params : [params];
          const first = arr[0] as { dataIndex?: number } | undefined;
          const idx = typeof first?.dataIndex === "number" ? first.dataIndex : -1;
          const point = idx >= 0 ? points[idx] : undefined;
          if (!point) {
            return "";
          }
          return [
            `<div style="font-size:10px;color:${theme.inkMuted};margin-bottom:3px;">${escapeChartHtml(point.observedAt)} · ${escapeChartHtml(point.rateType)}</div>`,
            `<div style="font-weight:600;color:${theme.accent};">1 ${escapeChartHtml(point.fromCurrency)} = ${escapeChartHtml(point.rateDecimal)} ${escapeChartHtml(point.toCurrency)}</div>`,
            `<div style="font-size:10px;color:${theme.inkSecondary};margin-top:2px;">Source: ${escapeChartHtml(point.source)}</div>`,
          ].join("");
        },
      },
      xAxis: {
        type: "category",
        data: dates,
        boundaryGap: false,
        axisLine: { lineStyle: { color: theme.hairline } },
        axisTick: { show: false },
        axisLabel: { color: theme.inkMuted, fontFamily: theme.fontMono, fontSize: 10 },
      },
      yAxis: {
        type: "value",
        scale: true,
        splitLine: { lineStyle: { color: theme.hairline } },
        axisLabel: { color: theme.inkMuted, fontFamily: theme.fontMono, fontSize: 10 },
      },
      series: [
        {
          name: trendSeries ? `${trendSeries.from}/${trendSeries.to}` : "Rate",
          type: "line",
          smooth: false,
          symbol: "circle",
          symbolSize: 6,
          data: values,
          lineStyle: { color: theme.accent, width: 2 },
          itemStyle: { color: theme.accent, borderColor: theme.surface, borderWidth: 1.5 },
          areaStyle: {
            color: {
              type: "linear",
              x: 0,
              y: 0,
              x2: 0,
              y2: 1,
              colorStops: [
                { offset: 0, color: withAlpha(theme.accent, 0.2) },
                { offset: 1, color: withAlpha(theme.accent, 0.01) },
              ],
            },
          },
        },
      ],
    };
  }, [trendSeries]);

  const hasPairFilter = fromFilter !== ALL_PAIR_SENTINEL || toFilter !== ALL_PAIR_SENTINEL;

  return (
    <Panel>
      <PanelHeader
        title={
          <span className="inline-flex items-center gap-2">
            <span>FX Rate Trajectory</span>
            {trendSeries && (
              <Badge tone="accent" mono size="xs">
                {trendSeries.from} → {trendSeries.to}
              </Badge>
            )}
          </span>
        }
        description={
          trendSeries
            ? `${trendSeries.points.length} observation${trendSeries.points.length === 1 ? "" : "s"} plotted chronologically`
            : "Record an FX rate snapshot to visualize historical rate movements"
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <div className="w-32">
              <Select value={fromFilter} onValueChange={onFromFilterChange}>
                <SelectTrigger
                  aria-label="Filter source currency"
                  className="h-7 font-mono text-xs"
                >
                  <SelectValue placeholder="From" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL_PAIR_SENTINEL}>From: All</SelectItem>
                  {activeCurrencies.map((currency) => (
                    <SelectItem key={currency.code} value={currency.code}>
                      <span className="font-mono">{currency.code}</span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="w-32">
              <Select value={toFilter} onValueChange={onToFilterChange}>
                <SelectTrigger
                  aria-label="Filter target currency"
                  className="h-7 font-mono text-xs"
                >
                  <SelectValue placeholder="To" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL_PAIR_SENTINEL}>To: All</SelectItem>
                  {activeCurrencies.map((currency) => (
                    <SelectItem key={currency.code} value={currency.code}>
                      <span className="font-mono">{currency.code}</span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {hasPairFilter && (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                leftIcon={<X className="h-3 w-3" />}
                onClick={onClearPairFilter}
              >
                Clear
              </Button>
            )}
          </div>
        }
      />
      <PanelBody>
        <FinncaChart
          option={fxTrendOption}
          ariaLabel={
            trendSeries
              ? `FX rate trend chart for ${trendSeries.from} to ${trendSeries.to}`
              : "FX rate trend chart"
          }
          height={230}
          loading={isLoading}
          empty={!isLoading && (!trendSeries || trendSeries.points.length === 0)}
          emptyMessage="No FX rate observations match the selected currency pair."
          testId="fx-trend-chart"
        />
      </PanelBody>
    </Panel>
  );
}
