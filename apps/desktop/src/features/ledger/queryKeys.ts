import type { LedgerQueryFilter_Serialize } from "@/lib/bindings";

export const LEDGER_QUERY_KEY = ["ledger"] as const;

export const ledgerPageQueryKey = (filter: LedgerQueryFilter_Serialize) =>
  ["ledger", "page", filter] as const;

export const ledgerEntryQueryKey = (entryId: string) => ["ledger", "entry", entryId] as const;

export const TAGS_QUERY_KEY = ["tags"] as const;

export const vaultSettingsQueryKey = (vaultId: string | undefined) =>
  ["vault-settings", vaultId] as const;
