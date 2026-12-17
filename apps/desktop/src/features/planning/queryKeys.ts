export const PLANNING_QUERY_KEY = ["planning"] as const;

export const budgetsQueryKey = (vaultId: string | null | undefined, asOfDate: string | null) =>
  ["planning", "budgets", vaultId ?? null, asOfDate] as const;

export const scheduledQueryKey = (vaultId: string | null | undefined, asOfDate: string | null) =>
  ["planning", "scheduled", vaultId ?? null, asOfDate] as const;
