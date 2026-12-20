import { PRIVACY_MASK } from "@/lib/money";

const SHORT_MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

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

export function formatDisplayDate(
  isoDate: string | null | undefined,
  pattern = "YYYY-MM-DD",
): string {
  if (!isoDate) {
    return "—";
  }
  const dateOnly = isoDate.length >= 10 ? isoDate.slice(0, 10) : isoDate;
  if (!isValidIsoDate(dateOnly)) {
    return isoDate;
  }
  const [yearStr, monthStr, dayStr] = dateOnly.split("-");
  switch (pattern) {
    case "DD/MM/YYYY":
      return `${dayStr}/${monthStr}/${yearStr}`;
    case "MM/DD/YYYY":
      return `${monthStr}/${dayStr}/${yearStr}`;
    case "DD MMM YYYY": {
      const monthIndex = Number(monthStr) - 1;
      const monthLabel = SHORT_MONTHS[monthIndex] ?? monthStr;
      return `${dayStr} ${monthLabel} ${yearStr}`;
    }
    default:
      return dateOnly;
  }
}

export function getTodayIsoDate(): string {
  const now = new Date();
  const year = String(now.getFullYear()).padStart(4, "0");
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function getMonthStartIsoDate(isoDate: string = getTodayIsoDate()): string {
  if (!isValidIsoDate(isoDate)) {
    return `${getTodayIsoDate().slice(0, 7)}-01`;
  }
  return `${isoDate.slice(0, 7)}-01`;
}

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

export function shiftDaysIsoDate(isoDate: string, deltaDays: number): string {
  const safeDate = isValidIsoDate(isoDate) ? isoDate : getTodayIsoDate();
  const [yearStr, monthStr, dayStr] = safeDate.split("-");
  const utcMs = Date.UTC(Number(yearStr), Number(monthStr) - 1, Number(dayStr) + deltaDays);
  return new Date(utcMs).toISOString().slice(0, 10);
}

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
