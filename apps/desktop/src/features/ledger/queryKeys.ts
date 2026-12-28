import type { LedgerQueryFilter_Serialize } from "@/lib/bindings";
import { LEDGER_QUERY_KEY } from "@/lib/queryKeys";

export { TAGS_QUERY_KEY, tagsQueryKey, vaultSettingsQueryKey } from "@/lib/queryKeys";
export { LEDGER_QUERY_KEY };

export const ledgerPageQueryKey = (
  vaultId: string | null | undefined,
  filter: LedgerQueryFilter_Serialize,
) => ["ledger", "page", vaultId ?? null, filter] as const;

export const ledgerEntryQueryKey = (vaultId: string | null | undefined, entryId: string) =>
  ["ledger", "entry", vaultId ?? null, entryId] as const;
