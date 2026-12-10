export const REPORTS_QUERY_KEY = ["reports"] as const;

export const incomeStatementQueryKey = (
  vaultId: string | null | undefined,
  dateFrom: string,
  dateTo: string,
  comparePrior: boolean,
) => ["reports", "income-statement", vaultId ?? null, dateFrom, dateTo, comparePrior] as const;

export const balanceSheetQueryKey = (vaultId: string | null | undefined, asOfDate: string) =>
  ["reports", "balance-sheet", vaultId ?? null, asOfDate] as const;

export const cashFlowStatementQueryKey = (
  vaultId: string | null | undefined,
  dateFrom: string,
  dateTo: string,
) => ["reports", "cash-flow", vaultId ?? null, dateFrom, dateTo] as const;

export const trialBalanceQueryKey = (vaultId: string | null | undefined, asOfDate: string) =>
  ["reports", "trial-balance", vaultId ?? null, asOfDate] as const;

export const visualAnalyticsQueryKey = (
  vaultId: string | null | undefined,
  dateFrom: string,
  dateTo: string,
) => ["reports", "visual-analytics", vaultId ?? null, dateFrom, dateTo] as const;
