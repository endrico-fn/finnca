import type { CurrencyDef } from "@/lib/bindings";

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

const MAX_EXPONENT = 8;
const POSITIVE_DECIMAL_PATTERN = /^(?:\d+(?:\.\d*)?|\.\d+)$/;
const SIGNED_DECIMAL_PATTERN = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;

function clampExponent(exponent: number): number {
  if (!Number.isFinite(exponent)) {
    return 0;
  }
  return Math.max(0, Math.min(MAX_EXPONENT, Math.trunc(exponent)));
}

function groupThousands(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function isTightCurrencySymbol(symbol: string): boolean {
  return symbol.length === 1 && !/[A-Za-z0-9]/.test(symbol);
}

function parseUnsignedDecimalPartsToMinorBigInt(
  unsignedRaw: string,
  exponent: number,
): bigint | null {
  if (unsignedRaw.length === 0 || !POSITIVE_DECIMAL_PATTERN.test(unsignedRaw)) {
    return null;
  }

  const safeExponent = clampExponent(exponent);
  const [wholeRaw = "", fracRaw = ""] = unsignedRaw.split(".");
  const significantFrac = fracRaw.replace(/0+$/, "");

  if (significantFrac.length > safeExponent) {
    return null;
  }

  const wholeDigits = wholeRaw.length > 0 ? wholeRaw : "0";
  const fracPadded = safeExponent > 0 ? significantFrac.padEnd(safeExponent, "0") : "";
  return BigInt(`${wholeDigits}${fracPadded}`);
}

/**
 * Parses a strictly positive plain decimal string into exact `BigInt` minor units
 * by string splitting at `.` (zero floating-point arithmetic).
 */
export function parsePositiveDecimalToMinorBigInt(raw: string, exponent: number): bigint | null {
  const minor = parseUnsignedDecimalPartsToMinorBigInt(raw.trim(), exponent);
  return minor !== null && minor > 0n ? minor : null;
}

/**
 * Parses a signed plain decimal string (including `0` and negative values) into
 * exact `BigInt` minor units without floating-point arithmetic.
 */
export function parseSignedDecimalToMinorBigInt(raw: string, exponent: number): bigint | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || !SIGNED_DECIMAL_PATTERN.test(trimmed)) {
    return null;
  }

  const isNegative = trimmed.startsWith("-");
  const unsignedRaw =
    trimmed.startsWith("-") || trimmed.startsWith("+") ? trimmed.slice(1) : trimmed;
  const magnitude = parseUnsignedDecimalPartsToMinorBigInt(unsignedRaw, exponent);
  if (magnitude === null) {
    return null;
  }
  return isNegative && magnitude > 0n ? -magnitude : magnitude;
}

/**
 * Formats an exact `BigInt` minor-unit amount as a plain decimal string (no grouping)
 * suitable for form inputs and balance delta badges.
 */
export function formatMinorBigIntDecimal(amountMinor: bigint, exponent: number): string {
  const safeExponent = clampExponent(exponent);
  const signPrefix = amountMinor < 0n ? "-" : "";
  const absMinor = amountMinor < 0n ? -amountMinor : amountMinor;

  if (safeExponent === 0) {
    return `${signPrefix}${absMinor.toString()}`;
  }

  const divisor = 10n ** BigInt(safeExponent);
  const wholePart = absMinor / divisor;
  const fracPart = absMinor % divisor;
  return `${signPrefix}${wholePart.toString()}.${fracPart.toString().padStart(safeExponent, "0")}`;
}

/**
 * Formats an exact `BigInt` minor-unit amount with currency symbol, thousands grouping,
 * and optional explicit `+` sign using zero floating-point math.
 */
export function formatMinorBigIntMoney(
  amountMinor: bigint,
  exponent: number,
  symbol: string,
  options?: { showSign?: boolean },
): string {
  const safeExponent = clampExponent(exponent);
  const isNegative = amountMinor < 0n;
  const isPositive = amountMinor > 0n;
  const absMinor = isNegative ? -amountMinor : amountMinor;

  const divisor = 10n ** BigInt(safeExponent);
  const wholePart = absMinor / divisor;
  const fracPart = absMinor % divisor;

  const wholeFormatted = groupThousands(wholePart.toString());
  const numericFormatted =
    safeExponent > 0
      ? `${wholeFormatted}.${fracPart.toString().padStart(safeExponent, "0")}`
      : wholeFormatted;

  const signPrefix = isNegative ? "-" : isPositive && options?.showSign ? "+" : "";
  const trimmedSymbol = symbol.trim();

  if (trimmedSymbol.length === 0) {
    return `${signPrefix}${numericFormatted}`;
  }

  if (isTightCurrencySymbol(trimmedSymbol)) {
    return `${signPrefix}${trimmedSymbol}${numericFormatted}`;
  }

  return `${signPrefix}${trimmedSymbol} ${numericFormatted}`;
}

/**
 * Computes exact per-currency zero-sum deltas across split posting lines using `BigInt`
 * integer minor-unit arithmetic.
 */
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
    const minor = parsePositiveDecimalToMinorBigInt(rawAmount, currency.exponent);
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
