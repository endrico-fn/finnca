export { VAULT_SETTINGS_QUERY_KEY, vaultSettingsQueryKey } from "@/lib/queryKeys";

import { RULES_QUERY_KEY } from "@/lib/queryKeys";

export { RULES_QUERY_KEY };

export const rulesListQueryKey = (vaultId: string | null | undefined) =>
  ["rules", "list", vaultId ?? null] as const;
