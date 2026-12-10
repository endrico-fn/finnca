import { describe, expect, it } from "vitest";
import { extractPathPrefixes, matchesFuzzyPath } from "@/lib/pathFilter";

describe("matchesFuzzyPath", () => {
  it("matches empty or whitespace queries against any path", () => {
    expect(matchesFuzzyPath("Assets:Bank:BCA", "")).toBe(true);
    expect(matchesFuzzyPath("Assets:Bank:BCA", "   ")).toBe(true);
  });

  it("matches colon-segmented prefix shorthand queries", () => {
    expect(matchesFuzzyPath("Assets:Bank:BCA", "a:b:bca")).toBe(true);
    expect(matchesFuzzyPath("Expenses:Business:Cloud:AWS", "e:bus:cl")).toBe(true);
    expect(matchesFuzzyPath("Assets:Bank:BCA", "a:b:")).toBe(true);
    expect(matchesFuzzyPath("Assets:Bank:BCA", "e:b:bca")).toBe(false);
    expect(matchesFuzzyPath("Assets:Bank:BCA", "a:b:bca:extra")).toBe(false);
  });

  it("matches case-insensitive substrings and space-separated multi-token queries", () => {
    expect(matchesFuzzyPath("Assets:Bank:Wise:USD", "wise")).toBe(true);
    expect(matchesFuzzyPath("Assets:Bank:Wise:USD", "WISE")).toBe(true);
    expect(matchesFuzzyPath("Assets:Bank:Wise:USD", "bank usd")).toBe(true);
    expect(matchesFuzzyPath("Assets:Bank:Wise:USD", "bank eur")).toBe(false);
  });
});

describe("extractPathPrefixes", () => {
  it("extracts deduplicated sorted parent prefixes from flat colon paths", () => {
    expect(extractPathPrefixes(["Assets:Bank:BCA", "Assets:Bank:Wise:USD"])).toEqual([
      "Assets",
      "Assets:Bank",
      "Assets:Bank:Wise",
    ]);
  });

  it("handles single-segment paths, empty strings, and unsorted inputs", () => {
    expect(
      extractPathPrefixes([
        "Expenses:Food:Coffee",
        "Assets",
        "",
        "Assets:Cash",
        "Expenses:Food:Dining",
      ]),
    ).toEqual(["Assets", "Expenses", "Expenses:Food"]);
  });
});
