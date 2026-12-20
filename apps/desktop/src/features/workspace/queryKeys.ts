export { VAULT_SETTINGS_QUERY_KEY, vaultSettingsQueryKey } from "@/lib/queryKeys";

export const RULES_QUERY_KEY = ["rules"] as const;

export const rulesListQueryKey = (vaultId: string | null | undefined) =>
  ["rules", "list", vaultId ?? null] as const;
