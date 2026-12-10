import type { ComboboxOption } from "@/components/ui";
import { type CurrencyDef, commands } from "@/lib/bindings";
import { formatFinncaError } from "@/lib/format";

export const CURRENCIES_QUERY_KEY = ["currencies"] as const;

export const currenciesCatalogQueryKey = (vaultId: string | null | undefined) =>
  ["currencies", "catalog", vaultId ?? null] as const;

/**
 * Fetches the active or ISO-4217 currency catalog directly from Rust IPC.
 */
export async function fetchCurrenciesFromIpc(): Promise<CurrencyDef[]> {
  const result = await commands.listCurrencies();
  if (result.status === "error") {
    throw new Error(formatFinncaError(result.error));
  }
  return result.data;
}

/**
 * Maps `CurrencyDef[]` entries from Rust IPC into searchable `ComboboxOption[]`.
 */
export function toCurrencyComboboxOptions(currencies: readonly CurrencyDef[]): ComboboxOption[] {
  return currencies.map((currency) => {
    const decimalLabel = currency.exponent === 1 ? "decimal" : "decimals";
    const originTag = currency.isCustom ? " · Custom" : "";
    return {
      value: currency.code,
      badge: currency.code,
      label: currency.name,
      description: `${currency.symbol} · ${currency.exponent} ${decimalLabel}${originTag}`,
      keywords: [currency.code, currency.name, currency.symbol],
    };
  });
}
