import { useMutation, useQuery } from "@tanstack/react-query";
import { FolderTree, Plus } from "lucide-react";
import { useMemo, useState } from "react";
import { PageBody, PageFrame, PageHeader } from "@/components/shell";
import {
  Badge,
  Button,
  FinncaChart,
  Panel,
  PanelHeader,
  Tabs,
  TabsList,
  TabsTrigger,
} from "@/components/ui";
import { ACCOUNTS_QUERY_KEY } from "@/features/accounts/queryKeys";
import { fxExposureQueryKey, MissingFxBanner } from "@/features/currencies";
import { LEDGER_QUERY_KEY } from "@/features/ledger/queryKeys";
import { budgetsQueryKey, PLANNING_QUERY_KEY, scheduledQueryKey } from "@/features/planning";
import { type CurrencyDef, commands, type TimeRange } from "@/lib/bindings";
import { currenciesCatalogQueryKey, fetchCurrenciesFromIpc } from "@/lib/currencies";
import { formatFinncaError } from "@/lib/format";
import { queryClient } from "@/lib/queryClient";
import { useSessionStore } from "@/stores/sessionStore";
import { useUiStore } from "@/stores/uiStore";
import {
  buildCashflowChartOption,
  buildExpenseMixChartOption,
  buildNetWorthChartOption,
} from "./chartOptions";
import { OverviewActivityPanel, type OverviewActivityTab } from "./OverviewActivityPanel";
import { OverviewControlPanel, type OverviewControlTab } from "./OverviewControlPanel";
import { OverviewKpiStrip } from "./OverviewKpiStrip";
import {
  cashflowSeriesQueryKey,
  netWorthSeriesQueryKey,
  overviewMetricsQueryKey,
  overviewRecentEntriesQueryKey,
} from "./queryKeys";

type CockpitMode = "overview" | "charts" | "operations";
type AnalyticsChartTab = "net-worth" | "cashflow" | "expense-mix";

const RECENT_ENTRIES_LIMIT = 8;

const TIME_RANGE_TABS: ReadonlyArray<{ value: TimeRange; label: string }> = [
  { value: "OneMonth", label: "1M" },
  { value: "ThreeMonths", label: "3M" },
  { value: "SixMonths", label: "6M" },
  { value: "YearToDate", label: "YTD" },
  { value: "OneYear", label: "1Y" },
  { value: "All", label: "ALL" },
];

/**
 * Zero-scroll Executive Financial Cockpit combining the 5-card KPI row,
 * switchable analytics/control/activity panels, and focused view modes.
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
  const [cockpitMode, setCockpitMode] = useState<CockpitMode>("overview");
  const [chartTab, setChartTab] = useState<AnalyticsChartTab>("net-worth");
  const [controlTab, setControlTab] = useState<OverviewControlTab>("accounts");
  const [activityTab, setActivityTab] = useState<OverviewActivityTab>("recent");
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

  const budgetsQuery = useQuery({
    queryKey: budgetsQueryKey(vaultId, null),
    enabled: controlTab === "budgets" && cockpitMode !== "charts",
    queryFn: async () => {
      const result = await commands.listBudgets(null);
      if (result.status === "error") {
        throw new Error(formatFinncaError(result.error));
      }
      return result.data;
    },
  });

  const recentEntriesQuery = useQuery({
    queryKey: overviewRecentEntriesQueryKey(vaultId, RECENT_ENTRIES_LIMIT),
    enabled: activityTab === "recent" && cockpitMode !== "charts",
    queryFn: async () => {
      const result = await commands.queryEntries({
        limit: RECENT_ENTRIES_LIMIT,
        offset: 0,
      });
      if (result.status === "error") {
        throw new Error(formatFinncaError(result.error));
      }
      return result.data.items;
    },
  });

  const fxExposureQuery = useQuery({
    queryKey: fxExposureQueryKey(vaultId),
    enabled: activityTab === "fx" && cockpitMode !== "charts",
    queryFn: async () => {
      const result = await commands.getFxExposure();
      if (result.status === "error") {
        throw new Error(formatFinncaError(result.error));
      }
      return result.data.items;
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
      .slice(0, 6);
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

  const netWorthOption = useMemo(
    () => buildNetWorthChartOption(netWorthSeries, baseExponent, baseSymbol, privacyMode),
    [netWorthSeries, baseExponent, baseSymbol, privacyMode],
  );

  const cashflowOption = useMemo(
    () => buildCashflowChartOption(cashflowSeries, baseExponent, baseSymbol, privacyMode),
    [cashflowSeries, baseExponent, baseSymbol, privacyMode],
  );

  const expenseMixOption = useMemo(
    () => buildExpenseMixChartOption(metrics, baseExponent, baseSymbol, privacyMode),
    [metrics, baseExponent, baseSymbol, privacyMode],
  );

  const cashflowGranularity = range === "OneMonth" ? "Daily" : "Monthly";
  const scheduledErrorMessage = scheduledQuery.isError
    ? scheduledQuery.error instanceof Error
      ? scheduledQuery.error.message
      : "Failed to load scheduled entries."
    : null;

  return (
    <PageFrame>
      <PageHeader>
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-[15px] font-semibold leading-tight tracking-tight text-ink">
              Overview
            </h1>
            {baseCurrency && (
              <Badge tone="accent" mono size="xs">
                {baseCurrency}
              </Badge>
            )}
            {metrics && (
              <span className="hidden font-mono text-[10px] text-ink-muted tabular-nums sm:inline">
                As of {metrics.asOfDate}
              </span>
            )}
          </div>
          <p className="mt-0.5 text-[11px] text-ink-muted">
            Executive financial cockpit derived live from posted double-entry vault records.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Tabs value={cockpitMode} onValueChange={(value) => setCockpitMode(value as CockpitMode)}>
            <TabsList className="h-7 p-0.5">
              <TabsTrigger value="overview" className="h-6 px-2.5 text-[11px]">
                Overview
              </TabsTrigger>
              <TabsTrigger value="charts" className="h-6 px-2.5 text-[11px]">
                Charts
              </TabsTrigger>
              <TabsTrigger value="operations" className="h-6 px-2.5 text-[11px]">
                Operations
              </TabsTrigger>
            </TabsList>
          </Tabs>

          <span aria-hidden="true" className="hidden h-4 w-px bg-hairline-strong sm:block" />

          <Tabs value={range} onValueChange={(value) => setRange(value as TimeRange)}>
            <TabsList className="h-7 p-0.5">
              {TIME_RANGE_TABS.map((item) => (
                <TabsTrigger
                  key={item.value}
                  value={item.value}
                  className="h-6 px-2 font-mono text-[11px]"
                >
                  {item.label}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>

          <Button
            type="button"
            variant="primary"
            size="xs"
            leftIcon={<Plus className="h-3.5 w-3.5" />}
            onClick={requestQuickEntry}
          >
            New Entry
          </Button>
        </div>
      </PageHeader>

      <PageBody scroll="none" className="py-3" innerClassName="gap-3">
        {metricsQuery.isError && (
          <div
            role="alert"
            className="flex shrink-0 items-center justify-between gap-3 rounded-xs border border-negative-border bg-negative-subtle px-3 py-2 text-xs text-negative"
          >
            <span>
              {metricsQuery.error instanceof Error
                ? metricsQuery.error.message
                : "Failed to load overview metrics."}
            </span>
            <Button size="xs" variant="secondary" onClick={() => void metricsQuery.refetch()}>
              Retry
            </Button>
          </div>
        )}

        {missingFxCurrencies.length > 0 && (
          <MissingFxBanner
            currencies={missingFxCurrencies}
            onOpenCurrencies={() => setActiveRoute("currencies")}
            className="shrink-0"
          />
        )}

        {/* Zone 1: 5 KPI Cards */}
        <OverviewKpiStrip
          metrics={metrics}
          baseExponent={baseExponent}
          baseSymbol={baseSymbol}
          privacyMode={privacyMode}
        />

        {hasEmptyVault ? (
          <Panel className="flex min-h-0 flex-1 flex-col items-center justify-center p-6 text-center">
            <p className="font-mono text-[10px] uppercase tracking-[0.08em] text-accent">
              DOUBLE-ENTRY LEDGER INITIALIZED
            </p>
            <h2 className="mt-1.5 text-sm font-semibold text-ink">
              Vault Ready for First Journal Entry
            </h2>
            <p className="mt-1 max-w-md text-xs text-ink-muted">
              Record an opening balance or daily transaction to populate live Net Worth, Cashflow,
              and Account Liquidity telemetry.
            </p>
            <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
              <Button
                type="button"
                variant="primary"
                size="sm"
                leftIcon={<Plus className="h-3.5 w-3.5" />}
                onClick={requestQuickEntry}
              >
                New Entry
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                leftIcon={<FolderTree className="h-3.5 w-3.5" />}
                onClick={() => setActiveRoute("accounts")}
              >
                Configure Accounts
              </Button>
            </div>
          </Panel>
        ) : cockpitMode === "charts" ? (
          <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 lg:grid-cols-2">
            <Panel className="flex min-h-0 flex-col overflow-hidden">
              <PanelHeader
                title="Net Worth Trajectory"
                actions={
                  metrics && (
                    <span className="font-mono text-[10px] text-ink-muted tabular-nums">
                      As of {metrics.asOfDate}
                    </span>
                  )
                }
              />
              <div className="min-h-0 flex-1 p-2.5">
                <FinncaChart
                  option={netWorthOption}
                  ariaLabel="Net worth trajectory chart"
                  height="100%"
                  loading={netWorthQuery.isLoading}
                  empty={!netWorthQuery.isLoading && (netWorthSeries?.points.length ?? 0) === 0}
                  emptyMessage="No valuation snapshots available in this range."
                  testId="overview-net-worth-chart"
                />
              </div>
            </Panel>

            <Panel className="flex min-h-0 flex-col overflow-hidden">
              <PanelHeader
                title={`${cashflowGranularity} Cashflow`}
                actions={
                  <span className="font-mono text-[10px] text-ink-muted">
                    Inflow · Outflow · Net
                  </span>
                }
              />
              <div className="min-h-0 flex-1 p-2.5">
                <FinncaChart
                  option={cashflowOption}
                  ariaLabel="Monthly cashflow chart"
                  height="100%"
                  loading={cashflowQuery.isLoading}
                  empty={!cashflowQuery.isLoading && (cashflowSeries?.points.length ?? 0) === 0}
                  emptyMessage="No cashflow activity available in this range."
                  testId="overview-cashflow-chart"
                />
              </div>
            </Panel>
          </div>
        ) : cockpitMode === "operations" ? (
          <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
            <OverviewActivityPanel
              activeTab={activityTab}
              onTabChange={setActivityTab}
              recentEntries={recentEntriesQuery.data ?? []}
              recentLoading={recentEntriesQuery.isLoading}
              topExpensePaths={metrics?.topExpensePaths ?? []}
              fxExposureItems={fxExposureQuery.data ?? []}
              fxExposureLoading={fxExposureQuery.isLoading}
              baseCurrency={baseCurrency}
              baseSymbol={baseSymbol}
              baseExponent={baseExponent}
              privacyMode={privacyMode}
              onOpenAccountLedger={openLedgerForAccount}
              onNavigate={setActiveRoute}
            />
            <OverviewControlPanel
              activeTab={controlTab}
              onTabChange={setControlTab}
              liquidityAccounts={metrics?.liquidityAccounts ?? []}
              budgets={(budgetsQuery.data ?? []).filter((b) => b.isActive)}
              budgetsLoading={budgetsQuery.isLoading}
              scheduledEntries={upcomingScheduled}
              scheduledError={scheduledErrorMessage}
              onRetryScheduled={() => void scheduledQuery.refetch()}
              dueCount={dueCount}
              pendingPostScheduledId={pendingPostScheduledId}
              onPostScheduled={(id) => postScheduledMutation.mutate(id)}
              currencyByCode={currencyByCode}
              baseCurrency={baseCurrency}
              baseSymbol={baseSymbol}
              baseExponent={baseExponent}
              privacyMode={privacyMode}
              onOpenAccountLedger={openLedgerForAccount}
              onNavigate={setActiveRoute}
            />
          </div>
        ) : (
          <>
            {/* Middle Row: Zone 2 (Analytics Chart Toggle) + Zone 3 (Control Toggle) */}
            <div className="grid min-h-0 flex-[1.15] grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]">
              <Panel className="flex min-h-0 flex-col overflow-hidden">
                <div className="flex shrink-0 items-center justify-between gap-2 border-b border-hairline px-3 py-2">
                  <Tabs
                    value={chartTab}
                    onValueChange={(value) => setChartTab(value as AnalyticsChartTab)}
                  >
                    <TabsList className="h-7 p-0.5">
                      <TabsTrigger value="net-worth" className="h-6 px-2.5 text-[11px]">
                        Net Worth
                      </TabsTrigger>
                      <TabsTrigger value="cashflow" className="h-6 px-2.5 text-[11px]">
                        Cashflow
                      </TabsTrigger>
                      <TabsTrigger value="expense-mix" className="h-6 px-2.5 text-[11px]">
                        Expense Mix
                      </TabsTrigger>
                    </TabsList>
                  </Tabs>

                  <span className="font-mono text-[10px] text-ink-muted tabular-nums">
                    {chartTab === "net-worth"
                      ? metrics
                        ? `As of ${metrics.asOfDate}`
                        : "Equity curve"
                      : chartTab === "cashflow"
                        ? `${cashflowGranularity} cadence`
                        : "Period share"}
                  </span>
                </div>

                <div className="min-h-0 flex-1 p-2.5">
                  {chartTab === "net-worth" && (
                    <FinncaChart
                      option={netWorthOption}
                      ariaLabel="Net worth trajectory chart"
                      height="100%"
                      loading={netWorthQuery.isLoading}
                      empty={!netWorthQuery.isLoading && (netWorthSeries?.points.length ?? 0) === 0}
                      emptyMessage="No valuation snapshots available in this range."
                      testId="overview-net-worth-chart"
                    />
                  )}
                  {chartTab === "cashflow" && (
                    <FinncaChart
                      option={cashflowOption}
                      ariaLabel="Monthly cashflow chart"
                      height="100%"
                      loading={cashflowQuery.isLoading}
                      empty={!cashflowQuery.isLoading && (cashflowSeries?.points.length ?? 0) === 0}
                      emptyMessage="No cashflow activity available in this range."
                      testId="overview-cashflow-chart"
                    />
                  )}
                  {chartTab === "expense-mix" && (
                    <FinncaChart
                      option={expenseMixOption}
                      ariaLabel="Expense mix chart"
                      height="100%"
                      loading={metricsQuery.isLoading}
                      empty={
                        !metricsQuery.isLoading && (metrics?.topExpensePaths.length ?? 0) === 0
                      }
                      emptyMessage="No posted expenses recorded for the current period."
                      testId="overview-expense-mix-chart"
                    />
                  )}
                </div>
              </Panel>

              <OverviewControlPanel
                activeTab={controlTab}
                onTabChange={setControlTab}
                liquidityAccounts={metrics?.liquidityAccounts ?? []}
                budgets={(budgetsQuery.data ?? []).filter((b) => b.isActive)}
                budgetsLoading={budgetsQuery.isLoading}
                scheduledEntries={upcomingScheduled}
                scheduledError={scheduledErrorMessage}
                onRetryScheduled={() => void scheduledQuery.refetch()}
                dueCount={dueCount}
                pendingPostScheduledId={pendingPostScheduledId}
                onPostScheduled={(id) => postScheduledMutation.mutate(id)}
                currencyByCode={currencyByCode}
                baseCurrency={baseCurrency}
                baseSymbol={baseSymbol}
                baseExponent={baseExponent}
                privacyMode={privacyMode}
                onOpenAccountLedger={openLedgerForAccount}
                onNavigate={setActiveRoute}
              />
            </div>

            {/* Bottom Row: Zone 4 (Recent Entries | Top Expenses | FX Exposure) */}
            <div className="flex min-h-0 flex-[0.85] flex-col">
              <OverviewActivityPanel
                activeTab={activityTab}
                onTabChange={setActivityTab}
                recentEntries={recentEntriesQuery.data ?? []}
                recentLoading={recentEntriesQuery.isLoading}
                topExpensePaths={metrics?.topExpensePaths ?? []}
                fxExposureItems={fxExposureQuery.data ?? []}
                fxExposureLoading={fxExposureQuery.isLoading}
                baseCurrency={baseCurrency}
                baseSymbol={baseSymbol}
                baseExponent={baseExponent}
                privacyMode={privacyMode}
                onOpenAccountLedger={openLedgerForAccount}
                onNavigate={setActiveRoute}
              />
            </div>
          </>
        )}
      </PageBody>
    </PageFrame>
  );
}
