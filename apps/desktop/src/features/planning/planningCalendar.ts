import { parsePositiveDecimalToMinorBigInt } from "@/features/ledger/splitMath";
import type { BudgetPeriod, RecurrenceFrequency, ScheduledEntryItem } from "@/lib/bindings";

export interface CalendarOccurrence {
  schedule: ScheduledEntryItem;
  occurrenceDate: string;
  isLiveNextDue: boolean;
  isProjected: boolean;
  currencyCode: string;
  amountMinor: bigint | null;
}

export interface CalendarDayCell {
  date: string;
  dayOfMonth: number;
  inMonth: boolean;
  isToday: boolean;
  occurrences: CalendarOccurrence[];
}

export interface CurrencyTotalBucket {
  currencyCode: string;
  amountMinor: bigint;
}

export interface MonthCalendarModel {
  monthKey: string;
  monthLabel: string;
  cells: CalendarDayCell[];
  occurrencesByDate: Map<string, CalendarOccurrence[]>;
  inflowTotals: CurrencyTotalBucket[];
  outflowTotals: CurrencyTotalBucket[];
  netTotals: CurrencyTotalBucket[];
  totalOccurrences: number;
}

const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

export const WEEKDAY_HEADERS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

export function formatIsoDateParts(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, "0")}-${pad2(month)}-${pad2(day)}`;
}

export function parseIsoDateParts(
  isoDate: string,
): { year: number; month: number; day: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate.trim());
  if (!match) {
    return null;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }
  return { year, month, day };
}

export function daysInCalendarMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function addDaysIso(isoDate: string, deltaDays: number): string {
  const parts = parseIsoDateParts(isoDate);
  if (!parts) {
    return isoDate;
  }
  const ms = Date.UTC(parts.year, parts.month - 1, parts.day + deltaDays);
  const dt = new Date(ms);
  return formatIsoDateParts(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}

export function addMonthsClampedIso(
  isoDate: string,
  deltaMonths: number,
  anchorDay?: number | null,
): string {
  const parts = parseIsoDateParts(isoDate);
  if (!parts) {
    return isoDate;
  }
  const zeroBasedMonth = parts.month - 1 + deltaMonths;
  const targetYear = parts.year + Math.floor(zeroBasedMonth / 12);
  const targetMonth = (((zeroBasedMonth % 12) + 12) % 12) + 1;
  const maxDay = daysInCalendarMonth(targetYear, targetMonth);
  const desiredDay = anchorDay && anchorDay >= 1 && anchorDay <= 31 ? anchorDay : parts.day;
  return formatIsoDateParts(targetYear, targetMonth, Math.min(desiredDay, maxDay));
}

export function advanceScheduledOccurrence(
  isoDate: string,
  frequency: RecurrenceFrequency,
  anchorDay: number | null,
): string {
  switch (frequency) {
    case "Daily":
      return addDaysIso(isoDate, 1);
    case "Weekly":
      return addDaysIso(isoDate, 7);
    case "BiWeekly":
      return addDaysIso(isoDate, 14);
    case "Monthly":
      return addMonthsClampedIso(isoDate, 1, anchorDay);
    case "Quarterly":
      return addMonthsClampedIso(isoDate, 3, anchorDay);
    case "Yearly":
      return addMonthsClampedIso(isoDate, 12, anchorDay);
  }
}

export function shiftMonthKey(monthKey: string, deltaMonths: number): string {
  const match = /^(\d{4})-(\d{2})$/.exec(monthKey);
  if (!match) {
    return monthKey;
  }
  const shifted = addMonthsClampedIso(`${monthKey}-01`, deltaMonths, 1);
  return shifted.slice(0, 7);
}

export function formatMonthTitle(monthKey: string): string {
  const match = /^(\d{4})-(\d{2})$/.exec(monthKey);
  if (!match) {
    return monthKey;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const monthName = MONTH_NAMES[month - 1] ?? match[2];
  return `${monthName} ${year}`;
}

export function shiftBudgetPeriodDate(
  asOfIso: string,
  period: BudgetPeriod,
  delta: number,
): string {
  switch (period) {
    case "Monthly":
      return addMonthsClampedIso(asOfIso, delta, null);
    case "Quarterly":
      return addMonthsClampedIso(asOfIso, delta * 3, null);
    case "Yearly":
      return addMonthsClampedIso(asOfIso, delta * 12, null);
  }
}

function addToBucketMap(map: Map<string, bigint>, currencyCode: string, delta: bigint) {
  map.set(currencyCode, (map.get(currencyCode) ?? 0n) + delta);
}

function bucketMapToSortedArray(map: Map<string, bigint>): CurrencyTotalBucket[] {
  return Array.from(map.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([currencyCode, amountMinor]) => ({ currencyCode, amountMinor }));
}

export function buildMonthCalendarModel(
  items: readonly ScheduledEntryItem[],
  monthKey: string,
  todayIso: string,
  baseCurrency: string,
  currencyExponentLookup: (currencyCode: string) => number,
): MonthCalendarModel {
  const match = /^(\d{4})-(\d{2})$/.exec(monthKey);
  const year = match ? Number(match[1]) : Number(todayIso.slice(0, 4));
  const month = match ? Number(match[2]) : Number(todayIso.slice(5, 7));

  const monthStart = formatIsoDateParts(year, month, 1);
  const totalDays = daysInCalendarMonth(year, month);
  const monthEnd = formatIsoDateParts(year, month, totalDays);

  const occurrencesByDate = new Map<string, CalendarOccurrence[]>();
  const inflowMap = new Map<string, bigint>();
  const outflowMap = new Map<string, bigint>();
  const netMap = new Map<string, bigint>();

  for (const schedule of items) {
    if (!schedule.isActive) {
      continue;
    }

    const currencyCode = schedule.template.currencyCode ?? baseCurrency;
    const exponent = currencyExponentLookup(currencyCode);
    const amountMinor = parsePositiveDecimalToMinorBigInt(
      schedule.template.amountExpression,
      exponent,
    );

    let cursor = schedule.nextDueDate;
    let steps = 0;

    while (cursor <= monthEnd && steps < 96) {
      if (schedule.endDate && cursor > schedule.endDate) {
        break;
      }

      if (cursor >= monthStart && cursor <= monthEnd) {
        const isLiveNextDue = cursor === schedule.nextDueDate;
        const occ: CalendarOccurrence = {
          schedule,
          occurrenceDate: cursor,
          isLiveNextDue,
          isProjected: !isLiveNextDue,
          currencyCode,
          amountMinor,
        };
        const existing = occurrencesByDate.get(cursor);
        if (existing) {
          existing.push(occ);
        } else {
          occurrencesByDate.set(cursor, [occ]);
        }

        if (amountMinor !== null) {
          if (schedule.template.kind === "Income") {
            addToBucketMap(inflowMap, currencyCode, amountMinor);
            addToBucketMap(netMap, currencyCode, amountMinor);
          } else if (schedule.template.kind === "Expense") {
            addToBucketMap(outflowMap, currencyCode, amountMinor);
            addToBucketMap(netMap, currencyCode, -amountMinor);
          }
        }
      }

      const nextCursor = advanceScheduledOccurrence(
        cursor,
        schedule.frequency,
        schedule.anchorDay ?? null,
      );
      if (nextCursor <= cursor) {
        break;
      }
      cursor = nextCursor;
      steps += 1;
    }
  }

  const firstWeekdayUtc = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  const leadingBlankDays = (firstWeekdayUtc + 6) % 7;
  const totalGridCells = Math.ceil((leadingBlankDays + totalDays) / 7) * 7;
  const gridStartDate = addDaysIso(monthStart, -leadingBlankDays);

  const cells: CalendarDayCell[] = [];
  for (let i = 0; i < totalGridCells; i += 1) {
    const cellDate = addDaysIso(gridStartDate, i);
    const cellParts = parseIsoDateParts(cellDate);
    const inMonth = cellDate.startsWith(monthKey);
    cells.push({
      date: cellDate,
      dayOfMonth: cellParts?.day ?? 1,
      inMonth,
      isToday: cellDate === todayIso,
      occurrences: occurrencesByDate.get(cellDate) ?? [],
    });
  }

  let totalOccurrences = 0;
  for (const list of occurrencesByDate.values()) {
    totalOccurrences += list.length;
  }

  return {
    monthKey,
    monthLabel: formatMonthTitle(monthKey),
    cells,
    occurrencesByDate,
    inflowTotals: bucketMapToSortedArray(inflowMap),
    outflowTotals: bucketMapToSortedArray(outflowMap),
    netTotals: bucketMapToSortedArray(netMap),
    totalOccurrences,
  };
}
