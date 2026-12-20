export const MAX_CURRENCY_EXPONENT = 8;
export const PRIVACY_MASK = "••••••";

export function clampExponent(exponent: number): number {
  if (!Number.isFinite(exponent)) {
    return 0;
  }
  return Math.max(0, Math.min(MAX_CURRENCY_EXPONENT, Math.trunc(exponent)));
}

export function groupThousands(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

export function isTightCurrencySymbol(symbol: string): boolean {
  return symbol.length === 1 && !/[A-Za-z0-9]/.test(symbol);
}

const POSITIVE_DECIMAL_PATTERN = /^(?:\d+(?:\.\d*)?|\.\d+)$/;
const SIGNED_DECIMAL_PATTERN = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;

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

export function parsePositiveDecimalToMinorBigInt(raw: string, exponent: number): bigint | null {
  const minor = parseUnsignedDecimalPartsToMinorBigInt(raw.trim(), exponent);
  return minor !== null && minor > 0n ? minor : null;
}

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
