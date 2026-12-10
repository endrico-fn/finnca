export const RULES_QUERY_KEY = ["rules"] as const;

export const rulesListQueryKey = (vaultId: string | null | undefined) =>
  ["rules", "list", vaultId ?? null] as const;

export const VAULT_SETTINGS_QUERY_KEY = ["vault-settings"] as const;

export const vaultSettingsQueryKey = (vaultId: string | null | undefined) =>
  ["vault-settings", vaultId ?? null] as const;
