import { useMemo, useState } from "react";
import {
  Button,
  FinncaChart,
  type FinncaChartOption,
  Input,
  Panel,
  PanelBody,
  PanelHeader,
} from "@/components/ui";
import type { VisualAnalyticsReport_Serialize } from "@/lib/bindings";
import {
  buildChartTooltipStyle,
  escapeChartHtml,
  formatCompactAxisMoney,
  getChartSeriesColors,
  getFinncaChartTheme,
  minorToAxisDisplay,
  withAlpha,
} from "@/lib/chartTheme";
import { formatMinorMoney } from "@/lib/format";

export interface VisualAnalyticsTabProps {
  report?: VisualAnalyticsReport_Serialize;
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
}

type BreakdownChartMode = "bar" | "treemap";

/**
 * Visual Spending Analytics, Burn Rate, Cash Runway, Daily Heatmap, and FX Exposure charts.
 */
export function VisualAnalyticsTab({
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
}: VisualAnalyticsTabProps) {
  const [breakdownMode, setBreakdownMode] = useState<BreakdownChartMode>("bar");

  const expenseBreakdownOption = useMemo<FinncaChartOption>(() => {
    const theme = getFinncaChartTheme();
    const palette = getChartSeriesColors(theme);
    const items = report?.expenseBreakdown ?? [];
    const exp = report?.baseExponent ?? 2;
    const sym = report?.baseSymbol ?? "";

    if (breakdownMode === "treemap") {
      return {
        animationDuration: 240,
        tooltip: {
          ...buildChartTooltipStyle(theme),
          trigger: "item",
          formatter: (param: unknown) => {
            const p = param as { dataIndex?: number; name?: string } | undefined;
            const idx = typeof p?.dataIndex === "number" ? p.dataIndex - 1 : -1;
            const item = items.find((entry) => entry.pathPrefix === p?.name) ?? items[idx];
            if (!item) {
              return escapeChartHtml(p?.name ?? "");
            }
            const amtText = formatMinorMoney(item.amountMinor, exp, sym, {
              privacyBlur: privacyMode,
            });
            const pctText = privacyMode ? "••••••" : `${item.sharePct}%`;
            return [
              `<div style="font-size:10px;color:${theme.inkMuted};margin-bottom:3px;">${escapeChartHtml(item.pathPrefix)}</div>`,
              `<div style="font-weight:600;color:${theme.accent};">${escapeChartHtml(amtText)} (${escapeChartHtml(pctText)})</div>`,
            ].join("");
          },
        },
        series: [
          {
            type: "treemap",
            roam: false,
            nodeClick: false,
            breadcrumb: { show: false },
            itemStyle: {
              borderColor: theme.surface,
              borderWidth: 2,
              gapWidth: 2,
            },
            label: {
              show: true,
              color: theme.ink,
              fontFamily: theme.fontMono,
              fontSize: 11,
              formatter: (param: unknown) => {
                const name = (param as { name?: string })?.name ?? "";
                const item = items.find((entry) => entry.pathPrefix === name);
                const pct = privacyMode ? "••••" : item ? `${item.sharePct}%` : "";
                return pct ? `${name}\n${pct}` : name;
              },
            },
            data: items.map((item, idx) => ({
              name: item.pathPrefix,
              value: Math.max(0, minorToAxisDisplay(item.amountMinor, exp)),
              itemStyle: {
                color: withAlpha(palette[idx % palette.length] ?? theme.accent, 0.8),
              },
            })),
          },
        ],
      };
    }

    const ordered = items.slice(0, 10).reverse();
    return {
      animationDuration: 240,
      grid: { top: 12, right: 20, bottom: 24, left: 16, containLabel: true },
      tooltip: {
        ...buildChartTooltipStyle(theme),
        trigger: "axis",
        axisPointer: { type: "shadow", shadowStyle: { color: withAlpha(theme.hover, 0.55) } },
        formatter: (params: unknown) => {
          const arr = Array.isArray(params) ? params : [params];
          const first = arr[0] as { dataIndex?: number } | undefined;
          const idx = typeof first?.dataIndex === "number" ? first.dataIndex : -1;
          const item = idx >= 0 ? ordered[idx] : undefined;
          if (!item) {
            return "";
          }
          const amtText = formatMinorMoney(item.amountMinor, exp, sym, {
            privacyBlur: privacyMode,
          });
          const pctText = privacyMode ? "••••••" : `${item.sharePct}%`;
          return [
            `<div style="font-size:10px;color:${theme.inkMuted};margin-bottom:3px;">${escapeChartHtml(item.pathPrefix)}</div>`,
            `<div style="font-weight:600;color:${theme.negative};">${escapeChartHtml(amtText)} · ${escapeChartHtml(pctText)}</div>`,
          ].join("");
        },
      },
      xAxis: {
        type: "value",
        splitLine: { lineStyle: { color: theme.hairline } },
        axisLabel: {
          color: theme.inkMuted,
          fontFamily: theme.fontMono,
          fontSize: 10,
          formatter: (val: number) => formatCompactAxisMoney(val, sym, privacyMode),
        },
      },
      yAxis: {
        type: "category",
        data: ordered.map((item) => item.pathPrefix),
        axisLine: { lineStyle: { color: theme.hairline } },
        axisTick: { show: false },
        axisLabel: { color: theme.inkSecondary, fontFamily: theme.fontMono, fontSize: 10 },
      },
      series: [
        {
          name: "Expenses",
          type: "bar",
          barMaxWidth: 16,
          data: ordered.map((item) => minorToAxisDisplay(item.amountMinor, exp)),
          itemStyle: { color: theme.negative, borderRadius: [0, 2, 2, 0] },
        },
      ],
    };
  }, [report, breakdownMode, privacyMode]);

  const heatmapOption = useMemo<FinncaChartOption>(() => {
    const theme = getFinncaChartTheme();
    const daily = report?.dailySpending ?? [];
    const exp = report?.baseExponent ?? 2;
    const sym = report?.baseSymbol ?? "";
    const byDate = new Map(daily.map((point) => [point.date, point]));

    let maxMinor = 0;
    for (const point of daily) {
      if (point.outflowMinor > maxMinor) {
        maxMinor = point.outflowMinor;
      }
    }
    const maxAxis = Math.max(1, minorToAxisDisplay(maxMinor, exp));

    return {
      animationDuration: 200,
      tooltip: {
        ...buildChartTooltipStyle(theme),
        trigger: "item",
        formatter: (param: unknown) => {
          const val = (param as { value?: [string, number] })?.value;
          const date = val?.[0] ?? "";
          const point = byDate.get(date);
          const minor = point?.outflowMinor ?? 0;
          const amtText = formatMinorMoney(minor, exp, sym, { privacyBlur: privacyMode });
          return [
            `<div style="font-size:10px;color:${theme.inkMuted};margin-bottom:3px;">${escapeChartHtml(date)}</div>`,
            `<div style="font-weight:600;color:${theme.accent};">${escapeChartHtml(amtText)}</div>`,
          ].join("");
        },
      },
      visualMap: {
        show: false,
        min: 0,
        max: maxAxis,
        inRange: {
          color: [
            theme.elevated,
            withAlpha(theme.accent, 0.3),
            withAlpha(theme.accent, 0.65),
            theme.accent,
          ],
        },
      },
      calendar: {
        top: 28,
        left: 34,
        right: 16,
        bottom: 12,
        range: [report?.dateFrom ?? dateFrom, report?.dateTo ?? dateTo],
        cellSize: ["auto", 14],
        splitLine: { show: true, lineStyle: { color: theme.hairline, width: 1 } },
        itemStyle: {
          color: theme.canvas,
          borderColor: theme.hairline,
          borderWidth: 1,
        },
        dayLabel: { color: theme.inkMuted, fontFamily: theme.fontMono, fontSize: 10 },
        monthLabel: { color: theme.inkSecondary, fontFamily: theme.fontMono, fontSize: 10 },
        yearLabel: { show: false },
      },
      series: [
        {
          type: "heatmap",
          coordinateSystem: "calendar",
          data: daily.map((point) => [point.date, minorToAxisDisplay(point.outflowMinor, exp)]),
        },
      ],
    };
  }, [report, dateFrom, dateTo, privacyMode]);

  const exposureOption = useMemo<FinncaChartOption>(() => {
    const theme = getFinncaChartTheme();
    const items = (report?.currencyExposure ?? []).filter(
      (item) => item.baseEquivalentMinor !== null,
    );
    const exp = report?.baseExponent ?? 2;
    const sym = report?.baseSymbol ?? "";

    return {
      animationDuration: 220,
      grid: { top: 16, right: 20, bottom: 24, left: 48, containLabel: true },
      tooltip: {
        ...buildChartTooltipStyle(theme),
        trigger: "axis",
        axisPointer: { type: "shadow", shadowStyle: { color: withAlpha(theme.hover, 0.55) } },
        formatter: (params: unknown) => {
          const arr = Array.isArray(params) ? params : [params];
          const first = arr[0] as { dataIndex?: number } | undefined;
          const idx = typeof first?.dataIndex === "number" ? first.dataIndex : -1;
          const item = idx >= 0 ? items[idx] : undefined;
          if (!item || item.baseEquivalentMinor === null) {
            return "";
          }
          const nativeText = formatMinorMoney(item.netNativeMinor, item.exponent, item.symbol, {
            showSign: true,
            privacyBlur: privacyMode,
          });
          const baseText = formatMinorMoney(item.baseEquivalentMinor, exp, sym, {
            showSign: true,
            privacyBlur: privacyMode,
          });
          return [
            `<div style="font-size:10px;color:${theme.inkMuted};margin-bottom:3px;">${escapeChartHtml(item.currencyCode)}</div>`,
            `<div style="display:flex;justify-content:space-between;gap:12px;"><span style="color:${theme.inkSecondary};">Net Native</span><span>${escapeChartHtml(nativeText)}</span></div>`,
            `<div style="display:flex;justify-content:space-between;gap:12px;"><span style="color:${theme.inkSecondary};">Base Equiv</span><span style="font-weight:600;color:${theme.accent};">${escapeChartHtml(baseText)}</span></div>`,
          ].join("");
        },
      },
      xAxis: {
        type: "category",
        data: items.map((item) => item.currencyCode),
        axisLine: { lineStyle: { color: theme.hairline } },
        axisTick: { show: false },
        axisLabel: { color: theme.inkSecondary, fontFamily: theme.fontMono, fontSize: 11 },
      },
      yAxis: {
        type: "value",
        splitLine: { lineStyle: { color: theme.hairline } },
        axisLabel: {
          color: theme.inkMuted,
          fontFamily: theme.fontMono,
          fontSize: 10,
          formatter: (val: number) => formatCompactAxisMoney(val, sym, privacyMode),
        },
      },
      series: [
        {
          name: "Net Base Exposure",
          type: "bar",
          barMaxWidth: 28,
          data: items.map((item) => {
            const val = minorToAxisDisplay(item.baseEquivalentMinor ?? 0, exp);
            return {
              value: val,
              itemStyle: {
                color: val >= 0 ? theme.accent : theme.negative,
                borderRadius: val >= 0 ? [2, 2, 0, 0] : [0, 0, 2, 2],
              },
            };
          }),
        },
      ],
    };
  }, [report, privacyMode]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3 rounded-md border border-hairline bg-surface px-4 py-3">
        <div className="flex flex-wrap items-end gap-3">
          <div className="space-y-1">
            <label
              htmlFor="analytics-date-from"
              className="block font-mono text-[10px] uppercase tracking-wider text-ink-muted"
            >
              From Date
            </label>
            <Input
              id="analytics-date-from"
              type="date"
              inputSize="sm"
              mono
              value={dateFrom}
              onChange={(event) => onDateFromChange(event.target.value)}
            />
          </div>
          <div className="space-y-1">
            <label
              htmlFor="analytics-date-to"
              className="block font-mono text-[10px] uppercase tracking-wider text-ink-muted"
            >
              To Date
            </label>
            <Input
              id="analytics-date-to"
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
          <span>{errorMessage ?? "Failed to compute Visual Analytics."}</span>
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
                Avg Monthly Burn
              </div>
              <div className="mt-1 font-mono text-base font-semibold text-negative tabular-nums">
                {formatMinorMoney(
                  report.avgMonthlyBurnMinor,
                  report.baseExponent,
                  report.baseSymbol,
                  { privacyBlur: privacyMode },
                )}
              </div>
            </Panel>

            <Panel className="px-4 py-3">
              <div className="font-mono text-[10px] uppercase tracking-wider text-ink-muted">
                Liquid Assets
              </div>
              <div className="mt-1 font-mono text-base font-semibold text-accent tabular-nums">
                {formatMinorMoney(
                  report.liquidAssetsMinor,
                  report.baseExponent,
                  report.baseSymbol,
                  { privacyBlur: privacyMode },
                )}
              </div>
            </Panel>

            <Panel className="px-4 py-3">
              <div className="font-mono text-[10px] uppercase tracking-wider text-ink-muted">
                Estimated Cash Runway
              </div>
              <div className="mt-1 font-mono text-base font-semibold text-ink tabular-nums">
                {privacyMode
                  ? "••••••"
                  : report.runwayMonths
                    ? `${report.runwayMonths} mo`
                    : "No Net Burn"}
              </div>
            </Panel>
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <Panel>
              <PanelHeader
                title="Expense Breakdown"
                description="Spending categories grouped by 2-segment account prefix"
                actions={
                  <div className="inline-flex items-center rounded-sm border border-hairline bg-canvas p-0.5">
                    <button
                      type="button"
                      onClick={() => setBreakdownMode("bar")}
                      className={
                        breakdownMode === "bar"
                          ? "rounded-xs bg-elevated px-2 py-0.5 text-[11px] font-medium text-ink cursor-pointer"
                          : "rounded-xs px-2 py-0.5 text-[11px] text-ink-muted hover:text-ink cursor-pointer"
                      }
                    >
                      Bar
                    </button>
                    <button
                      type="button"
                      onClick={() => setBreakdownMode("treemap")}
                      className={
                        breakdownMode === "treemap"
                          ? "rounded-xs bg-elevated px-2 py-0.5 text-[11px] font-medium text-ink cursor-pointer"
                          : "rounded-xs px-2 py-0.5 text-[11px] text-ink-muted hover:text-ink cursor-pointer"
                      }
                    >
                      Treemap
                    </button>
                  </div>
                }
              />
              <PanelBody>
                <FinncaChart
                  option={expenseBreakdownOption}
                  ariaLabel="Expense breakdown chart"
                  height={250}
                  loading={isLoading}
                  empty={!isLoading && report.expenseBreakdown.length === 0}
                  emptyMessage="No posted expense categories in this date range."
                  testId="analytics-expense-chart"
                />
              </PanelBody>
            </Panel>

            <Panel>
              <PanelHeader
                title="Currency Exposure"
                description="Net base-currency valuation across active vault currencies"
              />
              <PanelBody>
                <FinncaChart
                  option={exposureOption}
                  ariaLabel="Currency exposure chart"
                  height={250}
                  loading={isLoading}
                  empty={
                    !isLoading &&
                    report.currencyExposure.every((item) => item.baseEquivalentMinor === null)
                  }
                  emptyMessage="No convertible multi-currency positions recorded."
                  testId="analytics-exposure-chart"
                />
              </PanelBody>
            </Panel>
          </div>

          <Panel>
            <PanelHeader
              title="Daily Spending Heatmap"
              description={`Daily expense intensity across ${report.dateFrom} .. ${report.dateTo}`}
            />
            <PanelBody>
              <FinncaChart
                option={heatmapOption}
                ariaLabel="Daily spending heatmap chart"
                height={180}
                loading={isLoading}
                empty={!isLoading && report.dailySpending.length === 0}
                emptyMessage="No daily spending records in this period."
                testId="analytics-heatmap-chart"
              />
            </PanelBody>
          </Panel>
        </>
      )}

      {isLoading && !report && (
        <Panel className="px-4 py-8 text-center font-mono text-xs text-ink-muted">
          Computing Visual Analytics...
        </Panel>
      )}
    </div>
  );
}
