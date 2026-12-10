export const ACCOUNTS_QUERY_KEY = ["accounts"] as const;

export const accountListQueryKey = (includeArchived: boolean, includeSystem: boolean) =>
  ["accounts", "list", { includeArchived, includeSystem }] as const;

export const accountDetailQueryKey = (accountId: string) =>
  ["accounts", "detail", accountId] as const;
