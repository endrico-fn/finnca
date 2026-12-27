import type { FinncaChartOption } from "@/components/ui";
import type { CashflowSeries, NetWorthSeries, OverviewMetrics_Serialize } from "@/lib/bindings";
import {
  buildChartTooltipStyle,
  escapeChartHtml,
  formatCompactAxisMoney,
  getFinncaChartTheme,
  minorToAxisDisplay,
  withAlpha,
} from "@/lib/chartTheme";
import { formatDisplayDate, formatPercentageValue } from "@/lib/dates";
import { formatMinorMoney } from "@/lib/format";

export function buildNetWorthChartOption(
  series: NetWorthSeries | undefined,
  baseExponent: number,
  baseSymbol: string,
  privacyMode: boolean,
  dateFormat = "YYYY-MM-DD",
): FinncaChartOption {
  const theme = getFinncaChartTheme();
  const points = series?.points ?? [];
  const exp = series?.baseExponent ?? baseExponent;
  const sym = series?.baseSymbol ?? baseSymbol;

  return {
    animationDuration: 220,
    grid: { top: 14, right: 14, bottom: 22, left: 56, containLabel: true },
    tooltip: {
      ...buildChartTooltipStyle(theme),
      trigger: "axis",
      axisPointer: {
        type: "cross",
        lineStyle: { color: theme.hairlineStrong, type: "dashed" },
        crossStyle: { color: theme.hairlineStrong },
        label: { show: false },
      },
      formatter: (params: unknown) => {
        const arr = Array.isArray(params) ? params : [params];
        const first = arr[0] as { dataIndex?: number } | undefined;
        const idx = typeof first?.dataIndex === "number" ? first.dataIndex : -1;
        const point = idx >= 0 ? points[idx] : undefined;
        if (!point) {
          return "";
        }
        const nwText = formatMinorMoney(point.netWorthMinor, exp, sym, {
          privacyBlur: privacyMode,
        });
        const assetsText = formatMinorMoney(point.assetsMinor, exp, sym, {
          privacyBlur: privacyMode,
        });
        const liabText = formatMinorMoney(point.liabilitiesMinor, exp, sym, {
          privacyBlur: privacyMode,
        });
        return [
          `<div style="font-size:10px;color:${theme.inkMuted};margin-bottom:4px;">${escapeChartHtml(formatDisplayDate(point.date, dateFormat))}</div>`,
          `<div style="display:flex;justify-content:space-between;gap:14px;"><span style="color:${theme.inkSecondary};">Net Worth</span><span style="font-weight:600;color:${theme.accent};">${escapeChartHtml(nwText)}</span></div>`,
          `<div style="display:flex;justify-content:space-between;gap:14px;"><span style="color:${theme.inkMuted};">Assets</span><span>${escapeChartHtml(assetsText)}</span></div>`,
          `<div style="display:flex;justify-content:space-between;gap:14px;"><span style="color:${theme.inkMuted};">Liabilities</span><span style="color:${theme.negative};">${escapeChartHtml(liabText)}</span></div>`,
        ].join("");
      },
    },
    xAxis: {
      type: "category",
      data: points.map((p) => formatDisplayDate(p.date, dateFormat)),
      boundaryGap: false,
      axisLine: { lineStyle: { color: theme.hairline } },
      axisTick: { show: false },
      axisLabel: { color: theme.inkMuted, fontFamily: theme.fontMono, fontSize: 10 },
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
        name: "Net Worth",
        type: "line",
        smooth: true,
        showSymbol: points.length <= 14,
        symbolSize: 5,
        data: points.map((p) => minorToAxisDisplay(p.netWorthMinor, exp)),
        lineStyle: { color: theme.accent, width: 2 },
        itemStyle: { color: theme.accent },
        areaStyle: {
          color: {
            type: "linear",
            x: 0,
            y: 0,
            x2: 0,
            y2: 1,
            colorStops: [
              { offset: 0, color: withAlpha(theme.accent, 0.25) },
              { offset: 1, color: withAlpha(theme.accent, 0.01) },
            ],
          },
        },
      },
    ],
  };
}

export function buildCashflowChartOption(
  series: CashflowSeries | undefined,
  baseExponent: number,
  baseSymbol: string,
  privacyMode: boolean,
): FinncaChartOption {
  const theme = getFinncaChartTheme();
  const points = series?.points ?? [];
  const exp = series?.baseExponent ?? baseExponent;
  const sym = series?.baseSymbol ?? baseSymbol;

  return {
    animationDuration: 220,
    grid: { top: 24, right: 14, bottom: 22, left: 56, containLabel: true },
    legend: {
      top: 0,
      right: 4,
      itemWidth: 10,
      itemHeight: 8,
      textStyle: { color: theme.inkSecondary, fontFamily: theme.fontMono, fontSize: 10 },
    },
    tooltip: {
      ...buildChartTooltipStyle(theme),
      trigger: "axis",
      axisPointer: {
        type: "shadow",
        shadowStyle: { color: withAlpha(theme.hover, 0.55) },
      },
      formatter: (params: unknown) => {
        const arr = Array.isArray(params) ? params : [params];
        const first = arr[0] as { dataIndex?: number } | undefined;
        const idx = typeof first?.dataIndex === "number" ? first.dataIndex : -1;
        const point = idx >= 0 ? points[idx] : undefined;
        if (!point) {
          return "";
        }
        const inflowText = formatMinorMoney(point.inflowMinor, exp, sym, {
          privacyBlur: privacyMode,
        });
        const outflowText = formatMinorMoney(point.outflowMinor, exp, sym, {
          privacyBlur: privacyMode,
        });
        const netText = formatMinorMoney(point.netMinor, exp, sym, {
          showSign: true,
          privacyBlur: privacyMode,
        });
        const netColor = point.netMinor >= 0 ? theme.positive : theme.negative;
        return [
          `<div style="font-size:10px;color:${theme.inkMuted};margin-bottom:4px;">${escapeChartHtml(point.period)}</div>`,
          `<div style="display:flex;justify-content:space-between;gap:14px;"><span style="color:${theme.inkSecondary};">Inflow</span><span style="color:${theme.positive};">${escapeChartHtml(inflowText)}</span></div>`,
          `<div style="display:flex;justify-content:space-between;gap:14px;"><span style="color:${theme.inkSecondary};">Outflow</span><span style="color:${theme.negative};">${escapeChartHtml(outflowText)}</span></div>`,
          `<div style="display:flex;justify-content:space-between;gap:14px;border-top:1px solid ${theme.hairline};margin-top:3px;padding-top:3px;"><span style="color:${theme.ink};">Net</span><span style="font-weight:600;color:${netColor};">${escapeChartHtml(netText)}</span></div>`,
        ].join("");
      },
    },
    xAxis: {
      type: "category",
      data: points.map((p) => p.period),
      axisLine: { lineStyle: { color: theme.hairline } },
      axisTick: { show: false },
      axisLabel: { color: theme.inkMuted, fontFamily: theme.fontMono, fontSize: 10 },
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
        name: "Inflow",
        type: "bar",
        barMaxWidth: 18,
        data: points.map((p) => minorToAxisDisplay(p.inflowMinor, exp)),
        itemStyle: { color: theme.positive, borderRadius: [2, 2, 0, 0] },
      },
      {
        name: "Outflow",
        type: "bar",
        barMaxWidth: 18,
        data: points.map((p) => minorToAxisDisplay(p.outflowMinor, exp)),
        itemStyle: { color: theme.negative, borderRadius: [2, 2, 0, 0] },
      },
      {
        name: "Net",
        type: "line",
        smooth: true,
        symbolSize: 5,
        data: points.map((p) => minorToAxisDisplay(p.netMinor, exp)),
        lineStyle: { color: theme.info, width: 1.75 },
        itemStyle: { color: theme.info },
      },
    ],
  };
}

export function buildExpenseMixChartOption(
  metrics: OverviewMetrics_Serialize | undefined,
  baseExponent: number,
  baseSymbol: string,
  privacyMode: boolean,
): FinncaChartOption {
  const theme = getFinncaChartTheme();
  const rows = (metrics?.topExpensePaths ?? []).slice(0, 6).reverse();
  const exp = metrics?.baseExponent ?? baseExponent;
  const sym = metrics?.baseSymbol ?? baseSymbol;

  return {
    animationDuration: 220,
    grid: { top: 10, right: 20, bottom: 20, left: 10, containLabel: true },
    tooltip: {
      ...buildChartTooltipStyle(theme),
      trigger: "axis",
      axisPointer: { type: "shadow", shadowStyle: { color: withAlpha(theme.hover, 0.55) } },
      formatter: (params: unknown) => {
        const arr = Array.isArray(params) ? params : [params];
        const first = arr[0] as { dataIndex?: number } | undefined;
        const idx = typeof first?.dataIndex === "number" ? first.dataIndex : -1;
        const item = idx >= 0 ? rows[idx] : undefined;
        if (!item) {
          return "";
        }
        const amountText = formatMinorMoney(item.amountMinor, exp, sym, {
          privacyBlur: privacyMode,
        });
        const shareText = formatPercentageValue(item.sharePct, privacyMode);
        return [
          `<div style="font-size:10px;color:${theme.inkMuted};margin-bottom:4px;">${escapeChartHtml(item.pathPrefix)}</div>`,
          `<div style="display:flex;justify-content:space-between;gap:14px;"><span style="color:${theme.inkSecondary};">Spend</span><span style="font-weight:600;color:${theme.accent};">${escapeChartHtml(amountText)}</span></div>`,
          `<div style="display:flex;justify-content:space-between;gap:14px;"><span style="color:${theme.inkMuted};">Share</span><span>${escapeChartHtml(shareText)}</span></div>`,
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
      data: rows.map((row) => row.pathPrefix.replace(/^Expenses:/, "")),
      axisLine: { lineStyle: { color: theme.hairline } },
      axisTick: { show: false },
      axisLabel: {
        color: theme.inkSecondary,
        fontFamily: theme.fontMono,
        fontSize: 10,
        width: 120,
        overflow: "truncate",
      },
    },
    series: [
      {
        name: "Expenses",
        type: "bar",
        barMaxWidth: 16,
        data: rows.map((row) => minorToAxisDisplay(row.amountMinor, exp)),
        itemStyle: { color: theme.accent, borderRadius: [0, 2, 2, 0] },
      },
    ],
  };
}
