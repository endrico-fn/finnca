import { describe, expect, it } from "vitest";
import type { ScheduledEntryItem_Serialize } from "@/lib/bindings";
import { advanceScheduledOccurrence, buildMonthCalendarModel } from "../planningCalendar";

function makeScheduled(
  overrides?: Partial<ScheduledEntryItem_Serialize>,
): ScheduledEntryItem_Serialize {
  return {
    id: "sched-1",
    title: "Rent",
    frequency: "Monthly",
    nextDueDate: "2026-03-05",
    isOverdue: false,
    isDueToday: false,
    daysUntilDue: 4,
    template: {
      kind: "Expense",
      description: "Apartment rent",
      payee: "Landlord",
      fromAccountId: "acc-bank",
      toAccountId: "acc-rent",
      amountExpression: "1000.00",
      currencyCode: "USD",
      tags: [],
    },
    fromAccountPath: "Assets:Bank:Checking",
    toAccountPath: "Expenses:Housing:Rent",
    autoPost: false,
    isActive: true,
    anchorDay: null,
    endDate: null,
    ...overrides,
  };
}

describe("planningCalendar helpers", () => {
  it("advances Daily, Weekly, BiWeekly, Monthly, Quarterly, and Yearly with anchor clamping", () => {
    expect(advanceScheduledOccurrence("2026-03-01", "Daily", null)).toBe("2026-03-02");
    expect(advanceScheduledOccurrence("2026-03-01", "Weekly", null)).toBe("2026-03-08");
    expect(advanceScheduledOccurrence("2026-03-01", "BiWeekly", null)).toBe("2026-03-15");
    expect(advanceScheduledOccurrence("2026-01-31", "Monthly", 31)).toBe("2026-02-28");
    expect(advanceScheduledOccurrence("2026-02-28", "Monthly", 31)).toBe("2026-03-31");
    expect(advanceScheduledOccurrence("2026-01-31", "Quarterly", 31)).toBe("2026-04-30");
    expect(advanceScheduledOccurrence("2024-02-29", "Yearly", 29)).toBe("2025-02-28");
  });

  it("projects monthly occurrences, inflow/outflow totals, and endDate cutoff", () => {
    const items: ScheduledEntryItem_Serialize[] = [
      makeScheduled({
        id: "income-biweekly",
        title: "Bi-Weekly Payroll",
        frequency: "BiWeekly",
        nextDueDate: "2026-03-06",
        template: {
          kind: "Income",
          description: "Payroll",
          payee: "Employer",
          fromAccountId: "acc-inc",
          toAccountId: "acc-bank",
          amountExpression: "2500.00",
          currencyCode: "USD",
          tags: [],
        },
      }),
      makeScheduled({
        id: "exp-weekly-capped",
        title: "Weekly Cleaning",
        frequency: "Weekly",
        nextDueDate: "2026-03-04",
        endDate: "2026-03-12",
        template: {
          kind: "Expense",
          description: "Cleaning",
          payee: "Cleaner",
          fromAccountId: "acc-bank",
          toAccountId: "acc-exp",
          amountExpression: "100.00",
          currencyCode: "USD",
          tags: [],
        },
      }),
    ];

    const model = buildMonthCalendarModel(items, "2026-03", "2026-03-01", "USD", () => 2);

    expect(model.monthLabel).toBe("March 2026");
    expect(model.occurrencesByDate.get("2026-03-06")?.[0]?.isLiveNextDue).toBe(true);
    expect(model.occurrencesByDate.get("2026-03-20")?.[0]?.isProjected).toBe(true);
    expect(model.occurrencesByDate.get("2026-03-18")).toBeUndefined();
    expect(model.totalOccurrences).toBe(4);
    expect(model.inflowTotals).toEqual([{ currencyCode: "USD", amountMinor: 500_000n }]);
    expect(model.outflowTotals).toEqual([{ currencyCode: "USD", amountMinor: 20_000n }]);
    expect(model.netTotals).toEqual([{ currencyCode: "USD", amountMinor: 480_000n }]);
  });
});
