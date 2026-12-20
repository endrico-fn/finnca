import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { accountListQueryKey } from "@/features/accounts/queryKeys";
import { type CurrencyDef, commands } from "@/lib/bindings";
import { currenciesCatalogQueryKey, fetchCurrenciesFromIpc } from "@/lib/currencies";
import { formatFinncaError } from "@/lib/format";
import { tagsQueryKey, vaultSettingsQueryKey } from "@/lib/queryKeys";
import { useSessionStore } from "@/stores/sessionStore";

export function useVaultSettings() {
  const session = useSessionStore((state) => state.session);
  return useQuery({
    queryKey: vaultSettingsQueryKey(session?.vaultId),
    enabled: Boolean(session),
    queryFn: async () => {
      const result = await commands.getSettings();
      if (result.status === "error") {
        throw new Error(formatFinncaError(result.error));
      }
      return result.data;
    },
  });
}

export function useVaultAccounts(options?: { includeArchived?: boolean; includeSystem?: boolean }) {
  const session = useSessionStore((state) => state.session);
  const includeArchived = options?.includeArchived ?? false;
  const includeSystem = options?.includeSystem ?? false;

  return useQuery({
    queryKey: accountListQueryKey(session?.vaultId, includeArchived, includeSystem),
    enabled: Boolean(session),
    queryFn: async () => {
      const result = await commands.listAccounts({
        accountType: null,
        search: null,
        includeArchived,
        includeSystem,
      });
      if (result.status === "error") {
        throw new Error(formatFinncaError(result.error));
      }
      return result.data;
    },
  });
}

export function useVaultTags() {
  const session = useSessionStore((state) => state.session);
  return useQuery({
    queryKey: tagsQueryKey(session?.vaultId),
    enabled: Boolean(session),
    queryFn: async () => {
      const result = await commands.listTags();
      if (result.status === "error") {
        throw new Error(formatFinncaError(result.error));
      }
      return result.data;
    },
  });
}

export function useVaultCurrencies() {
  const session = useSessionStore((state) => state.session);
  return useQuery({
    queryKey: currenciesCatalogQueryKey(session?.vaultId ?? null),
    queryFn: fetchCurrenciesFromIpc,
  });
}

export function useCurrencyMap(): ReadonlyMap<string, CurrencyDef> {
  const { data } = useVaultCurrencies();
  return useMemo(() => {
    const map = new Map<string, CurrencyDef>();
    for (const item of data ?? []) {
      map.set(item.code, item);
    }
    return map;
  }, [data]);
}
