import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { ACCOUNTS_QUERY_KEY } from "@/features/accounts/queryKeys";
import { fxExposureQueryKey } from "@/features/currencies";
import { LEDGER_QUERY_KEY } from "@/features/ledger/queryKeys";
import { budgetsQueryKey, PLANNING_QUERY_KEY, scheduledQueryKey } from "@/features/planning";
import { useVaultSettings } from "@/hooks/useVaultQueries";
import { expectOk } from "@/lib/api";
import { type CurrencyDef, commands, type TimeRange } from "@/lib/bindings";
import { currenciesCatalogQueryKey, fetchCurrenciesFromIpc } from "@/lib/currencies";
import { queryClient } from "@/lib/queryClient";
import { REPORTS_QUERY_KEY } from "@/lib/queryKeys";
import { useSessionStore } from "@/stores/sessionStore";
import { useUiStore } from "@/stores/uiStore";
import {
  buildCashflowChartOption,
  buildExpenseMixChartOption,
  buildNetWorthChartOption,
} from "./chartOptions";
import type { OverviewActivityTab } from "./OverviewActivityPanel";
import type { OverviewControlTab } from "./OverviewControlPanel";
import {
  cashflowSeriesQueryKey,
  netWorthSeriesQueryKey,
  overviewMetricsQueryKey,
  overviewRecentEntriesQueryKey,
} from "./queryKeys";

export type CockpitMode = "overview" | "charts" | "operations";
export type AnalyticsChartTab = "net-worth" | "cashflow" | "expense-mix";

const RECENT_ENTRIES_LIMIT = 8;

export function useOverviewData(
  range: TimeRange,
  cockpitMode: CockpitMode,
  controlTab: OverviewControlTab,
  activityTab: OverviewActivityTab,
) {
  const session = useSessionStore((state) => state.session);
  const privacyMode = useUiStore((state) => state.privacyMode);
  const dateFormat = useUiStore((state) => state.dateFormat);
  const pushToast = useUiStore((state) => state.pushToast);

  const vaultId = session?.vaultId;
  const [pendingPostScheduledId, setPendingPostScheduledId] = useState<string | null>(null);

  const settingsQuery = useVaultSettings();

  const metricsQuery = useQuery({
    queryKey: overviewMetricsQueryKey(vaultId, range, null),
    placeholderData: keepPreviousData,
    queryFn: async () => expectOk(await commands.getOverviewMetricsForRange(range, null)),
  });

  const netWorthQuery = useQuery({
    queryKey: netWorthSeriesQueryKey(vaultId, range, null),
    placeholderData: keepPreviousData,
    queryFn: async () => expectOk(await commands.getNetWorthSeries(range, null)),
  });

  const cashflowQuery = useQuery({
    queryKey: cashflowSeriesQueryKey(vaultId, range, null),
    placeholderData: keepPreviousData,
    queryFn: async () => expectOk(await commands.getCashflowSeries(range, null)),
  });

  const scheduledQuery = useQuery({
    queryKey: scheduledQueryKey(vaultId, null),
    queryFn: async () => expectOk(await commands.listScheduled(null)),
  });

  const budgetsQuery = useQuery({
    queryKey: budgetsQueryKey(vaultId, null),
    enabled: controlTab === "budgets" && cockpitMode !== "charts",
    queryFn: async () => expectOk(await commands.listBudgets(null)),
  });

  const recentEntriesQuery = useQuery({
    queryKey: overviewRecentEntriesQueryKey(vaultId, RECENT_ENTRIES_LIMIT),
    enabled: activityTab === "recent" && cockpitMode !== "charts",
    queryFn: async () =>
      expectOk(
        await commands.queryEntries({
          limit: RECENT_ENTRIES_LIMIT,
          offset: 0,
        }),
      ).items,
  });

  const fxExposureQuery = useQuery({
    queryKey: fxExposureQueryKey(vaultId),
    enabled: activityTab === "fx" && cockpitMode !== "charts",
    queryFn: async () => expectOk(await commands.getFxExposure()).items,
  });

  const currenciesQuery = useQuery({
    queryKey: currenciesCatalogQueryKey(vaultId),
    queryFn: fetchCurrenciesFromIpc,
  });

  const postScheduledMutation = useMutation({
    mutationFn: async (scheduledId: string) =>
      expectOk(await commands.postScheduledNow(scheduledId, null)),
    onMutate: (scheduledId) => setPendingPostScheduledId(scheduledId),
    onSettled: () => setPendingPostScheduledId(null),
    onSuccess: async (entry) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: PLANNING_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: REPORTS_QUERY_KEY }),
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

  const isInitialLoading =
    !metricsQuery.isError &&
    !netWorthQuery.isError &&
    !cashflowQuery.isError &&
    (!metrics || !netWorthSeries || !cashflowSeries);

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
    () =>
      buildNetWorthChartOption(netWorthSeries, baseExponent, baseSymbol, privacyMode, dateFormat),
    [netWorthSeries, baseExponent, baseSymbol, privacyMode, dateFormat],
  );

  const cashflowOption = useMemo(
    () => buildCashflowChartOption(cashflowSeries, baseExponent, baseSymbol, privacyMode),
    [cashflowSeries, baseExponent, baseSymbol, privacyMode],
  );

  const expenseMixOption = useMemo(
    () => buildExpenseMixChartOption(metrics, baseExponent, baseSymbol, privacyMode),
    [metrics, baseExponent, baseSymbol, privacyMode],
  );

  return {
    privacyMode,
    accountingPolicy: settingsQuery.data?.accountingPolicy ?? "FlexiblePersonal",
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
    isInitialLoading,
    hasEmptyVault,
    netWorthOption,
    cashflowOption,
    expenseMixOption,
    cashflowGranularity: range === "OneMonth" ? "Daily" : "Monthly",
  };
}
