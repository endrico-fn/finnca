import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { useVaultAccounts, useVaultCurrencies, useVaultTags } from "@/hooks/useVaultQueries";
import { expectOk } from "@/lib/api";
import { commands } from "@/lib/bindings";
import { useSessionStore } from "@/stores/sessionStore";
import type { IncomeViewMode } from "./IncomeStatementTab";
import {
  balanceSheetQueryKey,
  cashFlowStatementQueryKey,
  incomeStatementQueryKey,
  multiPeriodIncomeQueryKey,
  trialBalanceQueryKey,
  visualAnalyticsQueryKey,
} from "./queryKeys";
import type { ReportExportPayload } from "./reportExport";
import type { ReportTabId } from "./useReportFilters";

interface ReportQueryInput {
  activeTab: ReportTabId;
  incomeViewMode: IncomeViewMode;
  dateFrom: string;
  dateTo: string;
  asOfDate: string;
  comparePrior: boolean;
  activeTagFilter: string | null;
  activeCurrencyFilter: string | null;
  validRange: boolean;
  validAsOf: boolean;
}

export function useReportQueries(input: ReportQueryInput) {
  const session = useSessionStore((state) => state.session);
  const vaultId = session?.vaultId;

  const accountsQuery = useVaultAccounts();
  const tagsQuery = useVaultTags();
  const currenciesQuery = useVaultCurrencies();

  const incomeQuery = useQuery({
    queryKey: incomeStatementQueryKey(
      vaultId,
      input.dateFrom,
      input.dateTo,
      input.comparePrior,
      input.activeTagFilter,
      input.activeCurrencyFilter,
    ),
    enabled: input.activeTab === "income" && input.incomeViewMode === "summary" && input.validRange,
    queryFn: async () =>
      expectOk(
        await commands.getIncomeStatementFiltered(
          input.dateFrom,
          input.dateTo,
          input.comparePrior,
          input.activeTagFilter,
          input.activeCurrencyFilter,
        ),
      ),
  });

  const multiPnlQuery = useQuery({
    queryKey: multiPeriodIncomeQueryKey(
      vaultId,
      input.dateFrom,
      input.dateTo,
      input.activeTagFilter,
      input.activeCurrencyFilter,
    ),
    enabled: input.activeTab === "income" && input.incomeViewMode === "monthly" && input.validRange,
    queryFn: async () =>
      expectOk(
        await commands.getMultiPeriodIncomeStatement(
          input.dateFrom,
          input.dateTo,
          input.activeTagFilter,
          input.activeCurrencyFilter,
        ),
      ),
  });

  const balanceQuery = useQuery({
    queryKey: balanceSheetQueryKey(vaultId, input.asOfDate),
    enabled: input.activeTab === "balance" && input.validAsOf,
    queryFn: async () => expectOk(await commands.getBalanceSheet(input.asOfDate)),
  });

  const cashFlowQuery = useQuery({
    queryKey: cashFlowStatementQueryKey(
      vaultId,
      input.dateFrom,
      input.dateTo,
      input.activeTagFilter,
      input.activeCurrencyFilter,
    ),
    enabled: input.activeTab === "cashflow" && input.validRange,
    queryFn: async () =>
      expectOk(
        await commands.getCashFlowStatementFiltered(
          input.dateFrom,
          input.dateTo,
          input.activeTagFilter,
          input.activeCurrencyFilter,
        ),
      ),
  });

  const trialQuery = useQuery({
    queryKey: trialBalanceQueryKey(vaultId, input.asOfDate),
    enabled: input.activeTab === "trial" && input.validAsOf,
    queryFn: async () => expectOk(await commands.getTrialBalance(input.asOfDate)),
  });

  const analyticsQuery = useQuery({
    queryKey: visualAnalyticsQueryKey(
      vaultId,
      input.dateFrom,
      input.dateTo,
      input.activeTagFilter,
      input.activeCurrencyFilter,
    ),
    enabled: input.activeTab === "analytics" && input.validRange,
    queryFn: async () =>
      expectOk(
        await commands.getVisualAnalyticsFiltered(
          input.dateFrom,
          input.dateTo,
          input.activeTagFilter,
          input.activeCurrencyFilter,
        ),
      ),
  });

  const activeExportPayload = useMemo<ReportExportPayload | null>(() => {
    switch (input.activeTab) {
      case "income":
        if (input.incomeViewMode === "monthly") {
          return multiPnlQuery.data ? { kind: "multi-pnl", data: multiPnlQuery.data } : null;
        }
        return incomeQuery.data ? { kind: "income", data: incomeQuery.data } : null;
      case "balance":
        return balanceQuery.data ? { kind: "balance", data: balanceQuery.data } : null;
      case "cashflow":
        return cashFlowQuery.data ? { kind: "cashflow", data: cashFlowQuery.data } : null;
      case "trial":
        return trialQuery.data ? { kind: "trial", data: trialQuery.data } : null;
      case "analytics":
        return analyticsQuery.data ? { kind: "analytics", data: analyticsQuery.data } : null;
    }
  }, [
    input.activeTab,
    input.incomeViewMode,
    incomeQuery.data,
    multiPnlQuery.data,
    balanceQuery.data,
    cashFlowQuery.data,
    trialQuery.data,
    analyticsQuery.data,
  ]);

  const missingFxCurrencies = useMemo(() => {
    switch (input.activeTab) {
      case "income":
        return input.incomeViewMode === "monthly"
          ? (multiPnlQuery.data?.missingFxCurrencies ?? [])
          : (incomeQuery.data?.missingFxCurrencies ?? []);
      case "balance":
        return balanceQuery.data?.missingFxCurrencies ?? [];
      case "cashflow":
        return cashFlowQuery.data?.missingFxCurrencies ?? [];
      case "trial":
        return [];
      case "analytics":
        return analyticsQuery.data?.missingFxCurrencies ?? [];
    }
  }, [
    input.activeTab,
    input.incomeViewMode,
    incomeQuery.data,
    multiPnlQuery.data,
    balanceQuery.data,
    cashFlowQuery.data,
    analyticsQuery.data,
  ]);

  const accountsByPath = useMemo(() => {
    const map = new Map<string, string>();
    for (const account of accountsQuery.data ?? []) {
      map.set(account.path, account.id);
    }
    return map;
  }, [accountsQuery.data]);

  return {
    accountsQuery,
    tagsQuery,
    currenciesQuery,
    incomeQuery,
    multiPnlQuery,
    balanceQuery,
    cashFlowQuery,
    trialQuery,
    analyticsQuery,
    activeExportPayload,
    missingFxCurrencies,
    accountsByPath,
  };
}
