import { FolderTree, Plus } from "lucide-react";
import { useState } from "react";
import { PageBody, PageFrame, PageHeader } from "@/components/shell";
import {
  AlertBanner,
  Badge,
  Button,
  FinncaChart,
  Panel,
  PanelHeader,
  Tabs,
  TabsList,
  TabsTrigger,
} from "@/components/ui";
import { MissingFxBanner } from "@/features/currencies";
import { EntryInspectorDrawer } from "@/features/ledger/EntryInspectorDrawer";
import type { TimeRange } from "@/lib/bindings";
import { formatDisplayDate } from "@/lib/dates";
import { useUiStore } from "@/stores/uiStore";
import { OverviewActivityPanel, type OverviewActivityTab } from "./OverviewActivityPanel";
import { OverviewControlPanel, type OverviewControlTab } from "./OverviewControlPanel";
import { OverviewKpiStrip } from "./OverviewKpiStrip";
import { type AnalyticsChartTab, type CockpitMode, useOverviewData } from "./useOverviewData";

const TIME_RANGE_TABS: ReadonlyArray<{ value: TimeRange; label: string }> = [
  { value: "OneMonth", label: "1M" },
  { value: "ThreeMonths", label: "3M" },
  { value: "SixMonths", label: "6M" },
  { value: "YearToDate", label: "YTD" },
  { value: "OneYear", label: "1Y" },
  { value: "All", label: "ALL" },
];

export function OverviewPage() {
  const dateFormat = useUiStore((state) => state.dateFormat);
  const requestQuickEntry = useUiStore((state) => state.requestQuickEntry);
  const openEntryComposer = useUiStore((state) => state.openEntryComposer);
  const openLedgerForAccount = useUiStore((state) => state.openLedgerForAccount);
  const setActiveRoute = useUiStore((state) => state.setActiveRoute);

  const [range, setRange] = useState<TimeRange>("SixMonths");
  const [cockpitMode, setCockpitMode] = useState<CockpitMode>("overview");
  const [chartTab, setChartTab] = useState<AnalyticsChartTab>("net-worth");
  const [controlTab, setControlTab] = useState<OverviewControlTab>("accounts");
  const [activityTab, setActivityTab] = useState<OverviewActivityTab>("recent");
  const [activeEntryId, setActiveEntryId] = useState<string | null>(null);

  const {
    privacyMode,
    accountingPolicy,
    metricsQuery,
    netWorthQuery,
    cashflowQuery,
    scheduledQuery,
    budgetsQuery,
    recentEntriesQuery,
    fxExposureQuery,
    postScheduledMutation,
    pendingPostScheduledId,
    currencyByCode,
    upcomingScheduled,
    dueCount,
    metrics,
    netWorthSeries,
    cashflowSeries,
    baseSymbol,
    baseExponent,
    baseCurrency,
    missingFxCurrencies,
    hasEmptyVault,
    netWorthOption,
    cashflowOption,
    expenseMixOption,
    cashflowGranularity,
  } = useOverviewData(range, cockpitMode, controlTab, activityTab);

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
            <h1 className="text-title font-semibold leading-tight tracking-tight text-ink">
              Overview
            </h1>
            {baseCurrency && (
              <Badge tone="accent" mono size="xs">
                {baseCurrency}
              </Badge>
            )}
            {metrics && (
              <span className="hidden font-mono text-caption text-ink-muted tabular-nums sm:inline">
                As of {formatDisplayDate(metrics.asOfDate, dateFormat)}
              </span>
            )}
          </div>
          <p className="mt-0.5 text-label text-ink-muted">
            Executive financial cockpit derived live from posted double-entry vault records.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Tabs value={cockpitMode} onValueChange={(value) => setCockpitMode(value as CockpitMode)}>
            <TabsList className="h-7 p-0.5">
              <TabsTrigger value="overview" className="h-6 px-2.5 text-label">
                Overview
              </TabsTrigger>
              <TabsTrigger value="charts" className="h-6 px-2.5 text-label">
                Charts
              </TabsTrigger>
              <TabsTrigger value="operations" className="h-6 px-2.5 text-label">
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
                  className="h-6 px-2 font-mono text-label"
                >
                  {item.label}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>

          <span aria-hidden="true" className="hidden h-4 w-px bg-hairline-strong sm:block" />

          <Button
            type="button"
            variant="primary"
            size="xs"
            leftIcon={<Plus className="h-3.5 w-3.5" />}
            onClick={requestQuickEntry}
          >
            <span>New Entry</span>
            <kbd className="ml-1 inline-flex h-4 min-w-4 items-center justify-center rounded-xs border border-ink-inverse/30 bg-ink-inverse/10 px-1 font-mono text-caption font-semibold leading-none text-ink-inverse">
              N
            </kbd>
          </Button>
        </div>
      </PageHeader>

      <PageBody scroll="none" innerClassName="gap-[var(--space-section-gap)]">
        {metricsQuery.isError && (
          <AlertBanner
            tone="negative"
            onRetry={() => void metricsQuery.refetch()}
            className="shrink-0"
          >
            {metricsQuery.error instanceof Error
              ? metricsQuery.error.message
              : "Failed to load overview metrics."}
          </AlertBanner>
        )}

        {missingFxCurrencies.length > 0 && (
          <MissingFxBanner
            currencies={missingFxCurrencies}
            onOpenCurrencies={() => setActiveRoute("currencies")}
            className="shrink-0"
          />
        )}

        <OverviewKpiStrip
          metrics={metrics}
          baseExponent={baseExponent}
          baseSymbol={baseSymbol}
          privacyMode={privacyMode}
        />

        {hasEmptyVault ? (
          <Panel className="flex min-h-0 flex-1 flex-col items-center justify-center p-6 text-center">
            <p className="font-mono text-caption uppercase tracking-[0.08em] text-accent">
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
          <div className="grid min-h-0 flex-1 grid-cols-1 gap-[var(--space-section-gap)] lg:grid-cols-2">
            <Panel className="flex min-h-0 flex-col overflow-hidden">
              <PanelHeader
                title="Net Worth Trajectory"
                actions={
                  metrics && (
                    <span className="font-mono text-caption text-ink-muted tabular-nums">
                      As of {formatDisplayDate(metrics.asOfDate, dateFormat)}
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
                  <span className="font-mono text-caption text-ink-muted">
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
          <div className="grid min-h-0 flex-1 grid-cols-1 gap-[var(--space-section-gap)] lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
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
            <div className="grid min-h-0 flex-[1.15] grid-cols-1 gap-[var(--space-section-gap)] lg:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]">
              <Panel className="flex min-h-0 flex-col overflow-hidden">
                <div className="flex shrink-0 items-center justify-between gap-2 border-b border-hairline px-3 py-2">
                  <Tabs
                    value={chartTab}
                    onValueChange={(value) => setChartTab(value as AnalyticsChartTab)}
                  >
                    <TabsList className="h-7 p-0.5">
                      <TabsTrigger value="net-worth" className="h-6 px-2.5 text-label">
                        Net Worth
                      </TabsTrigger>
                      <TabsTrigger value="cashflow" className="h-6 px-2.5 text-label">
                        Cashflow
                      </TabsTrigger>
                      <TabsTrigger value="expense-mix" className="h-6 px-2.5 text-label">
                        Expense Mix
                      </TabsTrigger>
                    </TabsList>
                  </Tabs>

                  <span className="font-mono text-caption text-ink-muted tabular-nums">
                    {chartTab === "net-worth"
                      ? metrics
                        ? `As of ${formatDisplayDate(metrics.asOfDate, dateFormat)}`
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
                onOpenEntry={(entryId) => setActiveEntryId(entryId)}
                onNavigate={setActiveRoute}
              />
            </div>
          </>
        )}
      </PageBody>

      <EntryInspectorDrawer
        entryId={activeEntryId}
        accountingPolicy={accountingPolicy}
        onClose={() => setActiveEntryId(null)}
        onSelectEntry={(id) => setActiveEntryId(id)}
        onEditEntry={(entry) => {
          setActiveEntryId(null);
          openEntryComposer({ mode: "split", editingEntry: entry });
        }}
        onDuplicateEntry={(entry) => {
          setActiveEntryId(null);
          openEntryComposer({
            mode: entry.entryMode === "Split" ? "split" : "quick",
            duplicateFrom: entry,
          });
        }}
      />
    </PageFrame>
  );
}
