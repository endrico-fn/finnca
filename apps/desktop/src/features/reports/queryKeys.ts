import { REPORTS_QUERY_KEY } from "@/lib/queryKeys";

export { REPORTS_QUERY_KEY };

export const incomeStatementQueryKey = (
  vaultId: string | null | undefined,
  dateFrom: string,
  dateTo: string,
  comparePrior: boolean,
  tagName: string | null = null,
  currencyCode: string | null = null,
) =>
  [
    "reports",
    "income-statement",
    vaultId ?? null,
    dateFrom,
    dateTo,
    comparePrior,
    tagName,
    currencyCode,
  ] as const;

export const multiPeriodIncomeQueryKey = (
  vaultId: string | null | undefined,
  dateFrom: string,
  dateTo: string,
  tagName: string | null = null,
  currencyCode: string | null = null,
) =>
  [
    "reports",
    "multi-period-pnl",
    vaultId ?? null,
    dateFrom,
    dateTo,
    tagName,
    currencyCode,
  ] as const;

export const balanceSheetQueryKey = (vaultId: string | null | undefined, asOfDate: string) =>
  ["reports", "balance-sheet", vaultId ?? null, asOfDate] as const;

export const cashFlowStatementQueryKey = (
  vaultId: string | null | undefined,
  dateFrom: string,
  dateTo: string,
  tagName: string | null = null,
  currencyCode: string | null = null,
) => ["reports", "cash-flow", vaultId ?? null, dateFrom, dateTo, tagName, currencyCode] as const;

export const trialBalanceQueryKey = (vaultId: string | null | undefined, asOfDate: string) =>
  ["reports", "trial-balance", vaultId ?? null, asOfDate] as const;

export const visualAnalyticsQueryKey = (
  vaultId: string | null | undefined,
  dateFrom: string,
  dateTo: string,
  tagName: string | null = null,
  currencyCode: string | null = null,
) =>
  [
    "reports",
    "visual-analytics",
    vaultId ?? null,
    dateFrom,
    dateTo,
    tagName,
    currencyCode,
  ] as const;
