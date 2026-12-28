import { PLANNING_QUERY_KEY } from "@/lib/queryKeys";

export { PLANNING_QUERY_KEY };

export const budgetsQueryKey = (vaultId: string | null | undefined, asOfDate: string | null) =>
  ["planning", "budgets", vaultId ?? null, asOfDate] as const;

export const scheduledQueryKey = (vaultId: string | null | undefined, asOfDate: string | null) =>
  ["planning", "scheduled", vaultId ?? null, asOfDate] as const;
