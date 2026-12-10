import type { LedgerQueryFilter_Serialize } from "@/lib/bindings";

export const LEDGER_QUERY_KEY = ["ledger"] as const;

export const ledgerPageQueryKey = (
  vaultId: string | null | undefined,
  filter: LedgerQueryFilter_Serialize,
) => ["ledger", "page", vaultId ?? null, filter] as const;

export const ledgerEntryQueryKey = (vaultId: string | null | undefined, entryId: string) =>
  ["ledger", "entry", vaultId ?? null, entryId] as const;

export const TAGS_QUERY_KEY = ["tags"] as const;

export const tagsQueryKey = (vaultId: string | null | undefined) =>
  ["tags", vaultId ?? null] as const;

export const vaultSettingsQueryKey = (vaultId: string | null | undefined) =>
  ["vault-settings", vaultId ?? null] as const;
