import { ACCOUNTS_QUERY_KEY, RECONCILIATION_QUERY_KEY } from "@/lib/queryKeys";

export { ACCOUNTS_QUERY_KEY, RECONCILIATION_QUERY_KEY };

export const accountListQueryKey = (
  vaultId: string | null | undefined,
  includeArchived: boolean,
  includeSystem: boolean,
) => ["accounts", "list", vaultId ?? null, { includeArchived, includeSystem }] as const;

export const accountDetailQueryKey = (vaultId: string | null | undefined, accountId: string) =>
  ["accounts", "detail", vaultId ?? null, accountId] as const;

export const accountRegisterQueryKey = (
  vaultId: string | null | undefined,
  accountId: string,
  filter: unknown,
) => ["accounts", "register", vaultId ?? null, accountId, filter] as const;

export const reconciliationSessionQueryKey = (
  vaultId: string | null | undefined,
  accountId: string,
) => ["reconciliation", "session", vaultId ?? null, accountId] as const;

export const reconciliationHistoryQueryKey = (
  vaultId: string | null | undefined,
  accountId: string,
) => ["reconciliation", "history", vaultId ?? null, accountId] as const;
