export const ACCOUNTS_QUERY_KEY = ["accounts"] as const;
export const CURRENCIES_QUERY_KEY = ["currencies"] as const;
export const FX_QUERY_KEY = ["fx"] as const;
export const LEDGER_QUERY_KEY = ["ledger"] as const;
export const PLANNING_QUERY_KEY = ["planning"] as const;
export const RECONCILIATION_QUERY_KEY = ["reconciliation"] as const;
export const REPORTS_QUERY_KEY = ["reports"] as const;
export const RULES_QUERY_KEY = ["rules"] as const;

export const VAULT_SETTINGS_QUERY_KEY = ["vault-settings"] as const;

export const vaultSettingsQueryKey = (vaultId: string | null | undefined) =>
  ["vault-settings", vaultId ?? null] as const;

export const TAGS_QUERY_KEY = ["tags"] as const;

export const tagsQueryKey = (vaultId: string | null | undefined) =>
  ["tags", vaultId ?? null] as const;

export const VAULT_TELEMETRY_QUERY_KEY = ["vault-telemetry"] as const;

export const vaultTelemetryQueryKey = (vaultId: string | null | undefined) =>
  ["vault-telemetry", vaultId ?? null] as const;

export const AUDIT_LOGS_QUERY_KEY = ["audit-logs"] as const;

export const auditLogsQueryKey = (
  vaultId: string | null | undefined,
  limit: number,
  offset: number,
) => ["audit-logs", vaultId ?? null, limit, offset] as const;

export const PAYEES_QUERY_KEY = ["payees"] as const;

export const payeesQueryKey = (vaultId: string | null | undefined, search: string) =>
  ["payees", vaultId ?? null, search] as const;
