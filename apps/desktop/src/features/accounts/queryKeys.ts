export const ACCOUNTS_QUERY_KEY = ["accounts"] as const;

export const accountListQueryKey = (
  vaultId: string | null | undefined,
  includeArchived: boolean,
  includeSystem: boolean,
) => ["accounts", "list", vaultId ?? null, { includeArchived, includeSystem }] as const;

export const accountDetailQueryKey = (vaultId: string | null | undefined, accountId: string) =>
  ["accounts", "detail", vaultId ?? null, accountId] as const;
