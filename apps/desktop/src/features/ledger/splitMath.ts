import type { CurrencyDef } from "@/lib/bindings";
import { parsePositiveExpressionToMinorBigInt } from "@/lib/expression";

export interface SplitDeltaLineInput {
  currencyCode: string;
  debitText: string;
  creditText: string;
}

export interface SplitCurrencyDelta {
  currencyCode: string;
  symbol: string;
  exponent: number;
  deltaMinor: bigint;
  isBalanced: boolean;
}

export interface SplitCurrencyDeltasResult {
  deltas: SplitCurrencyDelta[];
  allBalanced: boolean;
  hasParseError: boolean;
}

export function computeSplitCurrencyDeltas(
  lines: readonly SplitDeltaLineInput[],
  currencyByCode: ReadonlyMap<string, CurrencyDef>,
): SplitCurrencyDeltasResult {
  const totalsByCode = new Map<string, bigint>();
  let hasParseError = false;

  for (const line of lines) {
    const debitText = line.debitText.trim();
    const creditText = line.creditText.trim();

    if (debitText.length === 0 && creditText.length === 0) {
      continue;
    }

    if (debitText.length > 0 && creditText.length > 0) {
      hasParseError = true;
      continue;
    }

    const currency = currencyByCode.get(line.currencyCode);
    if (!currency) {
      hasParseError = true;
      continue;
    }

    const rawAmount = debitText.length > 0 ? debitText : creditText;
    const minor = parsePositiveExpressionToMinorBigInt(rawAmount, currency.exponent);
    if (minor === null) {
      hasParseError = true;
      continue;
    }

    const signedMinor = debitText.length > 0 ? minor : -minor;
    const current = totalsByCode.get(currency.code) ?? 0n;
    totalsByCode.set(currency.code, current + signedMinor);
  }

  const deltas: SplitCurrencyDelta[] = [];
  for (const [currencyCode, deltaMinor] of totalsByCode.entries()) {
    const currency = currencyByCode.get(currencyCode);
    if (!currency) {
      continue;
    }
    deltas.push({
      currencyCode,
      symbol: currency.symbol,
      exponent: currency.exponent,
      deltaMinor,
      isBalanced: deltaMinor === 0n,
    });
  }

  const allBalanced =
    deltas.length > 0 && !hasParseError && deltas.every((delta) => delta.isBalanced);

  return {
    deltas,
    allBalanced,
    hasParseError,
  };
}
