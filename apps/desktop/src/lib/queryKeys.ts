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
