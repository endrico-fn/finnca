import { describe, expect, it } from "vitest";
import { evaluateSafeArithmetic, parsePositiveExpressionToMinorBigInt } from "../expression";

describe("safe arithmetic expression evaluator", () => {
  it("evaluates valid positive arithmetic expressions into exact minor units", () => {
    expect(parsePositiveExpressionToMinorBigInt("100 + 25", 2)).toBe(12500n);
    expect(parsePositiveExpressionToMinorBigInt("250 * 2", 2)).toBe(50000n);
    expect(parsePositiveExpressionToMinorBigInt("(10 + 5) * 2.5", 2)).toBe(3750n);
    expect(parsePositiveExpressionToMinorBigInt("100.50", 2)).toBe(10050n);
    expect(parsePositiveExpressionToMinorBigInt("0.1 + 0.2", 2)).toBe(30n);
  });

  it("rejects non-positive results, division by zero, excessive precision, and malformed input", () => {
    expect(parsePositiveExpressionToMinorBigInt("10 - 20", 2)).toBeNull();
    expect(parsePositiveExpressionToMinorBigInt("10 - 10", 2)).toBeNull();
    expect(parsePositiveExpressionToMinorBigInt("10 / 0", 2)).toBeNull();
    expect(parsePositiveExpressionToMinorBigInt("10 / 3", 2)).toBeNull();
    expect(parsePositiveExpressionToMinorBigInt("abc", 2)).toBeNull();
    expect(evaluateSafeArithmetic(`${"1 + ".repeat(200)}1`)).toBeNull();
  });
});
