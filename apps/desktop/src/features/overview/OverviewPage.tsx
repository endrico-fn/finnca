import { useMutation, useQuery } from "@tanstack/react-query";
import { ArrowUpRight, CalendarClock, FolderTree, Play, Plus } from "lucide-react";
import { useMemo, useState } from "react";
import { PageBody, PageFrame, PageHeader } from "@/components/shell";
import {
  AccountPathDisplay,
  Badge,
  Button,
  FinncaChart,
  type FinncaChartOption,
  Panel,
  PanelBody,
  PanelHeader,
  Tabs,
  TabsList,
  TabsTrigger,
} from "@/components/ui";
import { ACCOUNTS_QUERY_KEY } from "@/features/accounts/queryKeys";
import { MissingFxBanner } from "@/features/currencies";
import { LEDGER_QUERY_KEY } from "@/features/ledger/queryKeys";
import {
  formatScheduledDisplayAmount,
  PLANNING_QUERY_KEY,
  scheduledQueryKey,
} from "@/features/planning";
import { type CurrencyDef, commands, type TimeRange } from "@/lib/bindings";
import {
  buildChartTooltipStyle,
  escapeChartHtml,
  formatCompactAxisMoney,
  getFinncaChartTheme,
  minorToAxisDisplay,
  withAlpha,
} from "@/lib/chartTheme";
import { cn } from "@/lib/cn";
import { currenciesCatalogQueryKey, fetchCurrenciesFromIpc } from "@/lib/currencies";
import { formatPercentageValue, getDeltaBadgeTone } from "@/lib/dates";
import { formatFinncaError, formatMinorMoney } from "@/lib/format";
import { queryClient } from "@/lib/queryClient";
import { useSessionStore } from "@/stores/sessionStore";
import { useUiStore } from "@/stores/uiStore";
import {
  cashflowSeriesQueryKey,
  netWorthSeriesQueryKey,
  overviewMetricsQueryKey,
} from "./queryKeys";

const TIME_RANGE_TABS: ReadonlyArray<{ value: TimeRange; label: string }> = [
  { value: "OneMonth", label: "1M" },
  { value: "ThreeMonths", label: "3M" },
  { value: "SixMonths", label: "6M" },
  { value: "YearToDate", label: "YTD" },
  { value: "OneYear", label: "1Y" },
  { value: "All", label: "ALL" },
];

/**
 * Executive Financial Cockpit displaying KPI velocity metrics, Net Worth and
 * Cashflow ECharts trajectories, top expense paths, and account liquidity.
 */
export function OverviewPage() {
  const session = useSessionStore((state) => state.session);
  const privacyMode = useUiStore((state) => state.privacyMode);
  const requestQuickEntry = useUiStore((state) => state.requestQuickEntry);
  const openLedgerForAccount = useUiStore((state) => state.openLedgerForAccount);
  const setActiveRoute = useUiStore((state) => state.setActiveRoute);
  const pushToast = useUiStore((state) => state.pushToast);

  const vaultId = session?.vaultId;
  const [range, setRange] = useState<TimeRange>("SixMonths");
  const [pendingPostScheduledId, setPendingPostScheduledId] = useState<string | null>(null);

  const metricsQuery = useQuery({
    queryKey: overviewMetricsQueryKey(vaultId, null),
    queryFn: async () => {
      const result = await commands.getOverviewMetrics(null);
      if (result.status === "error") {
        throw new Error(formatFinncaError(result.error));
      }
      return result.data;
    },
  });

  const netWorthQuery = useQuery({
    queryKey: netWorthSeriesQueryKey(vaultId, range, null),
    queryFn: async () => {
      const result = await commands.getNetWorthSeries(range, null);
      if (result.status === "error") {
        throw new Error(formatFinncaError(result.error));
      }
      return result.data;
    },
  });

  const cashflowQuery = useQuery({
    queryKey: cashflowSeriesQueryKey(vaultId, range, null),
    queryFn: async () => {
      const result = await commands.getCashflowSeries(range, null);
      if (result.status === "error") {
        throw new Error(formatFinncaError(result.error));
      }
      return result.data;
    },
  });

  const scheduledQuery = useQuery({
    queryKey: scheduledQueryKey(vaultId, null),
    queryFn: async () => {
      const result = await commands.listScheduled(null);
      if (result.status === "error") {
        throw new Error(formatFinncaError(result.error));
      }
      return result.data;
    },
  });

  const currenciesQuery = useQuery({
    queryKey: currenciesCatalogQueryKey(vaultId),
    queryFn: fetchCurrenciesFromIpc,
  });

  const postScheduledMutation = useMutation({
    mutationFn: async (scheduledId: string) => {
      const result = await commands.postScheduledNow(scheduledId, null);
      if (result.status === "error") {
        throw new Error(formatFinncaError(result.error));
      }
      return result.data;
    },
    onMutate: (scheduledId) => setPendingPostScheduledId(scheduledId),
    onSettled: () => setPendingPostScheduledId(null),
    onSuccess: async (entry) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: PLANNING_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: ["reports"] }),
        queryClient.invalidateQueries({ queryKey: LEDGER_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: ACCOUNTS_QUERY_KEY }),
      ]);
      pushToast({
        tone: "positive",
        title: "Scheduled entry posted",
        description: entry.description || entry.payee || entry.entryDate,
      });
    },
    onError: (error) => {
      pushToast({
        tone: "negative",
        title: "Failed to post scheduled entry",
        description: error instanceof Error ? error.message : "Post failed.",
      });
    },
  });

  const currencyByCode = useMemo(() => {
    const map = new Map<string, CurrencyDef>();
    for (const currency of currenciesQuery.data ?? []) {
      map.set(currency.code, currency);
    }
    return map;
  }, [currenciesQuery.data]);

  const upcomingScheduled = useMemo(() => {
    const active = (scheduledQuery.data ?? []).filter((item) => item.isActive);
    return active
      .slice()
      .sort((a, b) => a.daysUntilDue - b.daysUntilDue || a.nextDueDate.localeCompare(b.nextDueDate))
      .slice(0, 5);
  }, [scheduledQuery.data]);

  const dueCount = useMemo(
    () =>
      (scheduledQuery.data ?? []).filter(
        (item) => item.isActive && (item.isOverdue || item.isDueToday),
      ).length,
    [scheduledQuery.data],
  );

  const metrics = metricsQuery.data;
  const netWorthSeries = netWorthQuery.data;
  const cashflowSeries = cashflowQuery.data;

  const baseSymbol = metrics?.baseSymbol ?? netWorthSeries?.baseSymbol ?? "";
  const baseExponent = metrics?.baseExponent ?? netWorthSeries?.baseExponent ?? 2;
  const baseCurrency =
    metrics?.baseCurrency ?? netWorthSeries?.baseCurrency ?? session?.baseCurrency ?? "";

  const missingFxCurrencies = useMemo(() => {
    const merged = new Set<string>([
      ...(metrics?.missingFxCurrencies ?? []),
      ...(netWorthSeries?.missingFxCurrencies ?? []),
      ...(cashflowSeries?.missingFxCurrencies ?? []),
    ]);
    return Array.from(merged).sort();
  }, [
    metrics?.missingFxCurrencies,
    netWorthSeries?.missingFxCurrencies,
    cashflowSeries?.missingFxCurrencies,
  ]);

  const hasEmptyVault = useMemo(() => {
    if (!metrics || !netWorthSeries || !cashflowSeries) {
      return false;
    }
    return (
      netWorthSeries.points.length === 0 &&
      cashflowSeries.points.length === 0 &&
      metrics.totalAssetsMinor === 0 &&
      metrics.totalLiabilitiesMinor === 0 &&
      metrics.periodInflowMinor === 0 &&
      metrics.periodOutflowMinor === 0 &&
      metrics.topExpensePaths.length === 0
    );
  }, [metrics, netWorthSeries, cashflowSeries]);

  const netWorthOption = useMemo<FinncaChartOption>(() => {
    const theme = getFinncaChartTheme();
    const points = netWorthSeries?.points ?? [];
    const exp = netWorthSeries?.baseExponent ?? baseExponent;
    const sym = netWorthSeries?.baseSymbol ?? baseSymbol;

    return {
      animationDuration: 240,
      grid: { top: 18, right: 16, bottom: 26, left: 60, containLabel: true },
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
            `<div style="font-size:10px;color:${theme.inkMuted};margin-bottom:4px;">${escapeChartHtml(point.date)}</div>`,
            `<div style="display:flex;justify-content:space-between;gap:14px;"><span style="color:${theme.inkSecondary};">Net Worth</span><span style="font-weight:600;color:${theme.accent};">${escapeChartHtml(nwText)}</span></div>`,
            `<div style="display:flex;justify-content:space-between;gap:14px;"><span style="color:${theme.inkMuted};">Assets</span><span>${escapeChartHtml(assetsText)}</span></div>`,
            `<div style="display:flex;justify-content:space-between;gap:14px;"><span style="color:${theme.inkMuted};">Liabilities</span><span style="color:${theme.negative};">${escapeChartHtml(liabText)}</span></div>`,
          ].join("");
        },
      },
      xAxis: {
        type: "category",
        data: points.map((p) => p.date),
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
  }, [netWorthSeries, baseExponent, baseSymbol, privacyMode]);

  const cashflowOption = useMemo<FinncaChartOption>(() => {
    const theme = getFinncaChartTheme();
    const points = cashflowSeries?.points ?? [];
    const exp = cashflowSeries?.baseExponent ?? baseExponent;
    const sym = cashflowSeries?.baseSymbol ?? baseSymbol;

    return {
      animationDuration: 240,
      grid: { top: 28, right: 16, bottom: 26, left: 60, containLabel: true },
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
  }, [cashflowSeries, baseExponent, baseSymbol, privacyMode]);

  return (
    <PageFrame>
      <PageHeader>
        <div>
          <p className="font-mono text-[10px] uppercase tracking-[0.08em] text-ink-muted">
            {"WORKBENCH // OVERVIEW"}
          </p>
          <div className="mt-1 flex items-center gap-2">
            <h1 className="text-base font-semibold tracking-tight text-ink">Overview</h1>
            {baseCurrency && (
              <Badge tone="accent" mono size="xs">
                {baseCurrency}
              </Badge>
            )}
          </div>
          <p className="mt-0.5 text-xs text-ink-muted">
            Executive financial cockpit derived live from posted double-entry vault records.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <Tabs value={range} onValueChange={(value) => setRange(value as TimeRange)}>
            <TabsList variant="segmented" aria-label="Chart time range">
              {TIME_RANGE_TABS.map((item) => (
                <TabsTrigger key={item.value} value={item.value}>
                  <span className="font-mono text-[11px]">{item.label}</span>
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>

          <Button
            type="button"
            variant="primary"
            size="sm"
            leftIcon={<Plus className="h-3.5 w-3.5" />}
            onClick={requestQuickEntry}
          >
            New Entry
          </Button>
        </div>
      </PageHeader>

      <PageBody scroll="panel" innerClassName="flex flex-col gap-5">
        <MissingFxBanner
          currencies={missingFxCurrencies}
          onOpenCurrencies={() => setActiveRoute("currencies")}
        />

        {metricsQuery.isError && (
          <div
            role="alert"
            className="flex items-center justify-between gap-3 rounded-xs border border-negative-border bg-negative-subtle px-3.5 py-2.5 text-xs text-negative"
          >
            <span>
              {metricsQuery.error instanceof Error
                ? metricsQuery.error.message
                : "Failed to load executive overview telemetry."}
            </span>
            <Button size="xs" variant="secondary" onClick={() => void metricsQuery.refetch()}>
              Retry
            </Button>
          </div>
        )}

        {/* 5-card compact KPI Strip */}
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          <Panel className="px-3.5 py-3">
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono text-[10px] uppercase tracking-wider text-ink-muted">
                Net Worth
              </span>
              {metrics?.netWorthDeltaPct && (
                <Badge tone={getDeltaBadgeTone(metrics.netWorthDeltaPct)} mono size="xs">
                  {formatPercentageValue(metrics.netWorthDeltaPct, privacyMode)}
                </Badge>
              )}
            </div>
            <div className="mt-1.5 truncate font-mono text-base font-semibold text-ink tabular-nums">
              {metrics
                ? formatMinorMoney(metrics.netWorthMinor, baseExponent, baseSymbol, {
                    privacyBlur: privacyMode,
                  })
                : "—"}
            </div>
            <div className="mt-1 truncate font-mono text-[10px] text-ink-muted tabular-nums">
              {metrics
                ? `Assets ${formatMinorMoney(metrics.totalAssetsMinor, baseExponent, baseSymbol, {
                    privacyBlur: privacyMode,
                  })}`
                : "As of today"}
            </div>
          </Panel>

          <Panel className="px-3.5 py-3">
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono text-[10px] uppercase tracking-wider text-ink-muted">
                Period Inflow
              </span>
              {metrics?.inflowDeltaPct && (
                <Badge tone={getDeltaBadgeTone(metrics.inflowDeltaPct)} mono size="xs">
                  {formatPercentageValue(metrics.inflowDeltaPct, privacyMode)}
                </Badge>
              )}
            </div>
            <div className="mt-1.5 truncate font-mono text-base font-semibold text-positive tabular-nums">
              {metrics
                ? formatMinorMoney(metrics.periodInflowMinor, baseExponent, baseSymbol, {
                    privacyBlur: privacyMode,
                  })
                : "—"}
            </div>
            <div className="mt-1 truncate font-mono text-[10px] text-ink-muted">
              Month-to-date income
            </div>
          </Panel>

          <Panel className="px-3.5 py-3">
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono text-[10px] uppercase tracking-wider text-ink-muted">
                Period Outflow
              </span>
              {metrics?.outflowDeltaPct && (
                <Badge tone={getDeltaBadgeTone(metrics.outflowDeltaPct, true)} mono size="xs">
                  {formatPercentageValue(metrics.outflowDeltaPct, privacyMode)}
                </Badge>
              )}
            </div>
            <div className="mt-1.5 truncate font-mono text-base font-semibold text-negative tabular-nums">
              {metrics
                ? formatMinorMoney(metrics.periodOutflowMinor, baseExponent, baseSymbol, {
                    privacyBlur: privacyMode,
                  })
                : "—"}
            </div>
            <div className="mt-1 truncate font-mono text-[10px] text-ink-muted">
              Month-to-date expenses
            </div>
          </Panel>

          <Panel className="px-3.5 py-3">
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono text-[10px] uppercase tracking-wider text-ink-muted">
                Net Cashflow
              </span>
            </div>
            <div
              className={cn(
                "mt-1.5 truncate font-mono text-base font-semibold tabular-nums",
                privacyMode
                  ? "text-ink"
                  : metrics && metrics.netCashflowMinor >= 0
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
            <div className="mt-1 truncate font-mono text-[10px] text-ink-muted">
              Inflow − Outflow
            </div>
          </Panel>

          <Panel className="px-3.5 py-3">
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono text-[10px] uppercase tracking-wider text-ink-muted">
                Savings Rate
              </span>
            </div>
            <div className="mt-1.5 truncate font-mono text-base font-semibold text-ink tabular-nums">
              {metrics ? formatPercentageValue(metrics.savingsRatePct, privacyMode) : "—"}
            </div>
            <div className="mt-1 truncate font-mono text-[10px] text-ink-muted">
              Net surplus / inflow
            </div>
          </Panel>
        </div>

        {hasEmptyVault ? (
          <Panel>
            <PanelHeader
              title="Vault Ready for First Journal Entry"
              description="No posted ledger entries exist yet. Charts and liquidity metrics populate automatically from double-entry postings."
              actions={
                <Badge tone="neutral" mono size="xs">
                  EMPTY LEDGER
                </Badge>
              }
            />
            <PanelBody className="flex flex-wrap items-center justify-between gap-3">
              <p className="max-w-xl text-xs leading-relaxed text-ink-secondary">
                Record an opening balance or your first transaction in the Ledger, or configure your
                Chart of Accounts before posting entries.
              </p>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  leftIcon={<FolderTree className="h-3.5 w-3.5" />}
                  onClick={() => setActiveRoute("accounts")}
                >
                  Open Accounts
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  leftIcon={<Plus className="h-3.5 w-3.5" />}
                  onClick={requestQuickEntry}
                >
                  New Entry
                </Button>
              </div>
            </PanelBody>
          </Panel>
        ) : (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <Panel>
              <PanelHeader
                title="Net Worth Trajectory"
                description="Consolidated Assets minus Liabilities valued in base currency"
                actions={
                  metrics && (
                    <span className="font-mono text-[11px] text-ink-muted tabular-nums">
                      As of {metrics.asOfDate}
                    </span>
                  )
                }
              />
              <PanelBody>
                <FinncaChart
                  option={netWorthOption}
                  ariaLabel="Net worth trajectory chart"
                  height={250}
                  loading={netWorthQuery.isLoading}
                  empty={!netWorthQuery.isLoading && (netWorthSeries?.points.length ?? 0) === 0}
                  emptyMessage="No valuation snapshots available in this range."
                  testId="overview-net-worth-chart"
                />
              </PanelBody>
            </Panel>

            <Panel>
              <PanelHeader
                title="Monthly Cashflow"
                description={
                  range === "OneMonth"
                    ? "Daily operating inflow, outflow, and net surplus"
                    : "Monthly operating inflow, outflow, and net surplus"
                }
              />
              <PanelBody>
                <FinncaChart
                  option={cashflowOption}
                  ariaLabel="Monthly cashflow chart"
                  height={250}
                  loading={cashflowQuery.isLoading}
                  empty={!cashflowQuery.isLoading && (cashflowSeries?.points.length ?? 0) === 0}
                  emptyMessage="No cashflow activity available in this range."
                  testId="overview-cashflow-chart"
                />
              </PanelBody>
            </Panel>
          </div>
        )}

        {/* Bottom 2-Column Panels */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <Panel>
            <PanelHeader
              title="Top Expense Paths"
              description="Leading period-to-date expense categories by consolidated share"
              actions={
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  rightIcon={<ArrowUpRight className="h-3 w-3" />}
                  onClick={() => setActiveRoute("reports")}
                >
                  Reports
                </Button>
              }
            />
            <PanelBody compact>
              {metrics && metrics.topExpensePaths.length > 0 ? (
                <div className="space-y-2.5">
                  {metrics.topExpensePaths.map((item) => {
                    const rawShare = Number(item.sharePct);
                    const widthPct = Number.isFinite(rawShare)
                      ? Math.max(2, Math.min(100, rawShare))
                      : 0;
                    return (
                      <button
                        key={item.pathPrefix}
                        type="button"
                        onClick={() => openLedgerForAccount(item.pathPrefix)}
                        className="group block w-full rounded-xs border border-transparent px-2 py-1.5 text-left transition-colors hover:border-hairline hover:bg-hover/60 cursor-pointer"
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
                        <div className="mt-1.5 h-1 w-full overflow-hidden rounded-xs bg-canvas">
                          <div
                            className="h-full rounded-none bg-accent transition-all"
                            style={{ width: `${privacyMode ? 40 : widthPct}%` }}
                          />
                        </div>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <div className="py-8 text-center text-xs text-ink-muted">
                  No posted expenses recorded for the current period.
                </div>
              )}
            </PanelBody>
          </Panel>

          <Panel>
            <PanelHeader
              title="Account Liquidity Snapshot"
              description="Non-archived Asset and Liability balances ordered by magnitude"
              actions={
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  rightIcon={<ArrowUpRight className="h-3 w-3" />}
                  onClick={() => setActiveRoute("accounts")}
                >
                  Accounts
                </Button>
              }
            />
            <PanelBody compact>
              {metrics && metrics.liquidityAccounts.length > 0 ? (
                <div className="max-h-[300px] divide-y divide-hairline overflow-y-auto">
                  {metrics.liquidityAccounts.map((acct) => {
                    const isForeign = acct.nativeCurrency !== baseCurrency;
                    return (
                      <button
                        key={acct.accountId}
                        type="button"
                        onClick={() => openLedgerForAccount(acct.path)}
                        className="flex w-full items-center justify-between gap-3 px-2 py-2 text-left transition-colors hover:bg-hover/60 cursor-pointer"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <AccountPathDisplay path={acct.path} className="min-w-0" />
                            <Badge
                              tone={acct.accountType === "Asset" ? "accent" : "warning"}
                              size="xs"
                            >
                              {acct.accountType === "Asset" ? "Asset" : "Liability"}
                            </Badge>
                          </div>
                        </div>

                        <div className="shrink-0 text-right font-mono tabular-nums">
                          <div
                            className={cn(
                              "text-xs font-medium",
                              privacyMode
                                ? "text-ink-muted"
                                : acct.nativeMinor >= 0
                                  ? "text-ink"
                                  : "text-negative",
                            )}
                          >
                            {formatMinorMoney(
                              acct.nativeMinor,
                              acct.nativeExponent,
                              acct.nativeSymbol,
                              { privacyBlur: privacyMode },
                            )}
                          </div>
                          {isForeign && (
                            <div className="text-[10px] text-ink-muted">
                              {acct.baseEquivalentMinor !== null
                                ? `≈ ${formatMinorMoney(
                                    acct.baseEquivalentMinor,
                                    baseExponent,
                                    baseSymbol,
                                    { privacyBlur: privacyMode },
                                  )}`
                                : "Missing FX rate"}
                            </div>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <div className="py-8 text-center text-xs text-ink-muted">
                  No active Asset or Liability accounts found in this vault.
                </div>
              )}
            </PanelBody>
          </Panel>
        </div>

        {/* Due Scheduled Entries */}
        <Panel>
          <PanelHeader
            title={
              <span className="inline-flex items-center gap-2">
                <CalendarClock aria-hidden="true" className="h-4 w-4 text-accent" />
                <span>Due Scheduled Entries</span>
                {dueCount > 0 && (
                  <Badge tone="warning" mono size="xs">
                    {dueCount} due
                  </Badge>
                )}
              </span>
            }
            description="Overdue and upcoming recurring journal templates ready for 1-click posting"
            actions={
              <Button
                type="button"
                variant="ghost"
                size="xs"
                rightIcon={<ArrowUpRight className="h-3 w-3" />}
                onClick={() => setActiveRoute("planning")}
              >
                Planning
              </Button>
            }
          />
          <PanelBody compact>
            {scheduledQuery.isError ? (
              <div className="flex items-center justify-between gap-3 rounded-xs border border-negative-border bg-negative-subtle px-3 py-2 text-xs text-negative">
                <span>
                  {scheduledQuery.error instanceof Error
                    ? scheduledQuery.error.message
                    : "Failed to load scheduled entries."}
                </span>
                <Button size="xs" variant="secondary" onClick={() => void scheduledQuery.refetch()}>
                  Retry
                </Button>
              </div>
            ) : upcomingScheduled.length > 0 ? (
              <div className="divide-y divide-hairline">
                {upcomingScheduled.map((item) => {
                  const dueTone = item.isOverdue
                    ? "negative"
                    : item.isDueToday
                      ? "warning"
                      : "info";
                  const dueLabel = item.isOverdue
                    ? `Overdue ${Math.abs(item.daysUntilDue)}d`
                    : item.isDueToday
                      ? "Due Today"
                      : `In ${item.daysUntilDue}d`;

                  return (
                    <div
                      key={item.id}
                      className="flex flex-wrap items-center justify-between gap-3 px-2 py-2 first:pt-1 last:pb-1"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-xs font-medium text-ink">{item.title}</span>
                          <Badge tone={dueTone} mono size="xs">
                            {dueLabel}
                          </Badge>
                          <span className="font-mono text-[11px] text-ink-muted tabular-nums">
                            {item.nextDueDate}
                          </span>
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-ink-muted">
                          <AccountPathDisplay path={item.fromAccountPath} compact />
                          <span>→</span>
                          <AccountPathDisplay path={item.toAccountPath} compact />
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-2.5">
                        <span className="font-mono text-xs font-medium text-ink tabular-nums">
                          {formatScheduledDisplayAmount(
                            item,
                            currencyByCode,
                            baseCurrency,
                            privacyMode,
                          )}
                        </span>
                        <Button
                          type="button"
                          variant={item.isOverdue || item.isDueToday ? "primary" : "secondary"}
                          size="xs"
                          leftIcon={<Play className="h-3 w-3" />}
                          loading={pendingPostScheduledId === item.id}
                          onClick={() => postScheduledMutation.mutate(item.id)}
                        >
                          Post Now
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="py-5 text-center text-xs text-ink-muted">
                No active scheduled entries due or upcoming.
              </div>
            )}
          </PanelBody>
        </Panel>
      </PageBody>
    </PageFrame>
  );
}
