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
