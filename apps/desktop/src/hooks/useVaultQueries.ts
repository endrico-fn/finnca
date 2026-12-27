import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { accountListQueryKey } from "@/features/accounts/queryKeys";
import { expectOk } from "@/lib/api";
import { type CurrencyDef, commands } from "@/lib/bindings";
import { currenciesCatalogQueryKey, fetchCurrenciesFromIpc } from "@/lib/currencies";
import { tagsQueryKey, vaultSettingsQueryKey } from "@/lib/queryKeys";
import { useSessionStore } from "@/stores/sessionStore";

export function useVaultSettings(options?: { enabled?: boolean }) {
  const session = useSessionStore((state) => state.session);
  return useQuery({
    queryKey: vaultSettingsQueryKey(session?.vaultId),
    enabled: Boolean(session) && (options?.enabled ?? true),
    queryFn: async () => expectOk(await commands.getSettings()),
  });
}

export function useVaultAccounts(options?: {
  includeArchived?: boolean;
  includeSystem?: boolean;
  enabled?: boolean;
}) {
  const session = useSessionStore((state) => state.session);
  const includeArchived = options?.includeArchived ?? false;
  const includeSystem = options?.includeSystem ?? false;

  return useQuery({
    queryKey: accountListQueryKey(session?.vaultId, includeArchived, includeSystem),
    enabled: Boolean(session) && (options?.enabled ?? true),
    queryFn: async () =>
      expectOk(
        await commands.listAccounts({
          accountType: null,
          search: null,
          includeArchived,
          includeSystem,
        }),
      ),
  });
}

export function useVaultTags(options?: { enabled?: boolean }) {
  const session = useSessionStore((state) => state.session);
  return useQuery({
    queryKey: tagsQueryKey(session?.vaultId),
    enabled: Boolean(session) && (options?.enabled ?? true),
    queryFn: async () => expectOk(await commands.listTags()),
  });
}

export function useVaultCurrencies(options?: { enabled?: boolean }) {
  const session = useSessionStore((state) => state.session);
  return useQuery({
    queryKey: currenciesCatalogQueryKey(session?.vaultId ?? null),
    enabled: options?.enabled ?? true,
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
