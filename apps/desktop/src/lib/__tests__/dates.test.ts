import { describe, expect, it } from "vitest";
import {
  formatDisplayDate,
  formatPercentageValue,
  getDeltaBadgeTone,
  getFiscalYearStartIsoDate,
  getMonthStartIsoDate,
  isValidIsoDate,
  shiftDaysIsoDate,
} from "../dates";

describe("dates utilities", () => {
  it("validates strict calendar ISO dates", () => {
    expect(isValidIsoDate("2026-02-28")).toBe(true);
    expect(isValidIsoDate("2024-02-29")).toBe(true);
    expect(isValidIsoDate("2025-02-29")).toBe(false);
    expect(isValidIsoDate("2026-13-01")).toBe(false);
    expect(isValidIsoDate("2026/03/01")).toBe(false);
  });

  it("formats ISO dates according to VaultSettings dateFormat patterns", () => {
    expect(formatDisplayDate("2026-03-05", "YYYY-MM-DD")).toBe("2026-03-05");
    expect(formatDisplayDate("2026-03-05", "DD/MM/YYYY")).toBe("05/03/2026");
    expect(formatDisplayDate("2026-03-05", "MM/DD/YYYY")).toBe("03/05/2026");
    expect(formatDisplayDate("2026-03-05", "DD MMM YYYY")).toBe("05 Mar 2026");
    expect(formatDisplayDate("2026-12-17", "DD MMM YYYY")).toBe("17 Dec 2026");
    expect(formatDisplayDate("2026-03-05T10:15:00Z", "DD MMM YYYY")).toBe("05 Mar 2026");
    expect(formatDisplayDate(null, "DD/MM/YYYY")).toBe("—");
    expect(formatDisplayDate("", "DD/MM/YYYY")).toBe("—");
  });

  it("computes month start, fiscal year start, and shifted UTC dates", () => {
    expect(getMonthStartIsoDate("2026-03-19")).toBe("2026-03-01");
    expect(getFiscalYearStartIsoDate("2026-02-15", 4)).toBe("2025-04-01");
    expect(getFiscalYearStartIsoDate("2026-04-01", 4)).toBe("2026-04-01");
    expect(shiftDaysIsoDate("2026-03-01", -1)).toBe("2026-02-28");
  });

  it("formats percentage values and badge tones consistently", () => {
    expect(formatPercentageValue("+12.4", false)).toBe("+12.4%");
    expect(formatPercentageValue("+12.4", true)).toBe("••••••");
    expect(formatPercentageValue(null, false)).toBe("—");
    expect(getDeltaBadgeTone("+5.0")).toBe("positive");
    expect(getDeltaBadgeTone("-5.0")).toBe("negative");
    expect(getDeltaBadgeTone("+5.0", true)).toBe("negative");
    expect(getDeltaBadgeTone("0.0")).toBe("neutral");
  });
});
