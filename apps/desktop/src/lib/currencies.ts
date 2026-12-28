import type { ComboboxOption } from "@/components/ui";
import { expectOk } from "@/lib/api";
import { type CurrencyDef, commands } from "@/lib/bindings";
import { CURRENCIES_QUERY_KEY } from "@/lib/queryKeys";

export { CURRENCIES_QUERY_KEY };

export const currenciesCatalogQueryKey = (vaultId: string | null | undefined) =>
  [...CURRENCIES_QUERY_KEY, "catalog", vaultId ?? null] as const;

export async function fetchCurrenciesFromIpc(): Promise<CurrencyDef[]> {
  const result = await commands.listCurrencies();
  return expectOk(result);
}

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
