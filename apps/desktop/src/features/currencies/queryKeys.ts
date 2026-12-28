import type { FxRateFilter_Serialize } from "@/lib/bindings";

import { FX_QUERY_KEY } from "@/lib/queryKeys";

export { FX_QUERY_KEY };

export const allCurrenciesQueryKey = (vaultId: string | null | undefined) =>
  ["currencies", "all", vaultId ?? null] as const;

export const fxRatesQueryKey = (
  vaultId: string | null | undefined,
  filter: FxRateFilter_Serialize,
) => ["fx", "rates", vaultId ?? null, filter] as const;

export const fxExposureQueryKey = (vaultId: string | null | undefined) =>
  ["fx", "exposure", vaultId ?? null] as const;
