/**
 * Shared UTC ISO-8601 date and percentage formatting utilities for reports and analytics.
 */

const PRIVACY_MASK = "••••••";

/**
 * Validates a strict calendar `YYYY-MM-DD` date string.
 */
export function isValidIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const [yearStr, monthStr, dayStr] = value.split("-");
  const year = Number(yearStr);
  const month = Number(monthStr);
  const day = Number(dayStr);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
  );
}

/**
 * Returns today's UTC date formatted as `YYYY-MM-DD`.
 */
export function getTodayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Returns the first day (`YYYY-MM-01`) of the month containing `isoDate`.
 */
export function getMonthStartIsoDate(isoDate: string = getTodayIsoDate()): string {
  if (!isValidIsoDate(isoDate)) {
    return `${getTodayIsoDate().slice(0, 7)}-01`;
  }
  return `${isoDate.slice(0, 7)}-01`;
}

/**
 * Returns the fiscal-year start (`YYYY-MM-01`) covering `asOfDate` for `fiscalStartMonth` (`1..=12`).
 */
export function getFiscalYearStartIsoDate(
  asOfDate: string = getTodayIsoDate(),
  fiscalStartMonth = 1,
): string {
  const safeDate = isValidIsoDate(asOfDate) ? asOfDate : getTodayIsoDate();
  const safeMonth = Math.max(1, Math.min(12, Math.trunc(fiscalStartMonth)));
  const year = Number(safeDate.slice(0, 4));
  const month = Number(safeDate.slice(5, 7));
  const startYear = month >= safeMonth ? year : year - 1;
  return `${String(startYear).padStart(4, "0")}-${String(safeMonth).padStart(2, "0")}-01`;
}

/**
 * Shifts a valid `YYYY-MM-DD` date by `deltaDays` UTC calendar days.
 */
export function shiftDaysIsoDate(isoDate: string, deltaDays: number): string {
  const safeDate = isValidIsoDate(isoDate) ? isoDate : getTodayIsoDate();
  const [yearStr, monthStr, dayStr] = safeDate.split("-");
  const utcMs = Date.UTC(Number(yearStr), Number(monthStr) - 1, Number(dayStr) + deltaDays);
  return new Date(utcMs).toISOString().slice(0, 10);
}

/**
 * Formats a backend percentage string (e.g. `"+12.4"`, `"60.0"`) with Privacy Mode masking.
 */
export function formatPercentageValue(
  rawPct: string | null | undefined,
  privacyMode: boolean,
): string {
  if (privacyMode) {
    return PRIVACY_MASK;
  }
  if (!rawPct) {
    return "—";
  }
  return `${rawPct}%`;
}

/**
 * Determines semantic badge tone for a signed delta percentage string.
 */
export function getDeltaBadgeTone(
  rawPct: string | null | undefined,
  invertPolarity = false,
): "positive" | "negative" | "neutral" {
  if (!rawPct || rawPct === "0.0") {
    return "neutral";
  }
  const isPositive = rawPct.startsWith("+");
  const isNegative = rawPct.startsWith("-");
  if (!isPositive && !isNegative) {
    return "neutral";
  }
  if (invertPolarity) {
    return isPositive ? "negative" : "positive";
  }
  return isPositive ? "positive" : "negative";
}
