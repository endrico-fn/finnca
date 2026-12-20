import type { TimeRange } from "@/lib/bindings";

export const OVERVIEW_QUERY_ROOT = ["reports", "overview"] as const;

export const overviewMetricsQueryKey = (
  vaultId: string | null | undefined,
  range: TimeRange,
  asOfDate: string | null,
) => ["reports", "overview", "metrics", vaultId ?? null, range, asOfDate] as const;

export const netWorthSeriesQueryKey = (
  vaultId: string | null | undefined,
  range: TimeRange,
  asOfDate: string | null,
) => ["reports", "overview", "net-worth", vaultId ?? null, range, asOfDate] as const;

export const cashflowSeriesQueryKey = (
  vaultId: string | null | undefined,
  range: TimeRange,
  asOfDate: string | null,
) => ["reports", "overview", "cashflow", vaultId ?? null, range, asOfDate] as const;

export const overviewRecentEntriesQueryKey = (vaultId: string | null | undefined, limit: number) =>
  ["ledger", "entries", "overview-recent", vaultId ?? null, limit] as const;
