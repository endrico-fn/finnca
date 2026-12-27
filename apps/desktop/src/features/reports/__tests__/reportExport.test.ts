import { describe, expect, it } from "vitest";
import { serializeReportToCsv } from "../reportExport";

describe("reportExport CSV serialization & formula safety", () => {
  it("preserves negative decimals and signed deltas as numeric while neutralizing formula triggers", () => {
    const csv = serializeReportToCsv({
      kind: "income",
      data: {
        baseCurrency: "USD",
        baseSymbol: "$",
        baseExponent: 2,
        dateFrom: "2026-01-01",
        dateTo: "2026-01-31",
        priorDateFrom: "2025-12-01",
        priorDateTo: "2025-12-31",
        incomeLines: [
          {
            accountId: "inc-1",
            groupPrefix: "Income:Sales",
            path: '=HYPERLINK("http://bad")',
            nativeCurrency: "USD",
            nativeSymbol: "$",
            nativeExponent: 2,
            nativeMinor: -12345,
            baseMinor: -12345,
            priorBaseMinor: 10000,
            deltaPct: "-223.5",
          },
          {
            accountId: "inc-2",
            groupPrefix: " =CMD()",
            path: "\n=SUM(A1:A2)",
            nativeCurrency: "USD",
            nativeSymbol: "$",
            nativeExponent: 2,
            nativeMinor: 50000,
            baseMinor: 50000,
            priorBaseMinor: 40000,
            deltaPct: "+25.0",
          },
        ],
        expenseLines: [],
        totalIncomeMinor: 37655,
        totalExpenseMinor: 0,
        netIncomeMinor: 37655,
        priorNetIncomeMinor: 50000,
        netIncomeDeltaPct: "-24.7",
        missingFxCurrencies: [],
      },
    });

    // Negative amounts & signed deltas MUST stay numeric (no leading apostrophe).
    expect(csv).toContain(",-123.45,USD,-123.45,100.00,-223.5");
    expect(csv).not.toContain("'-123.45");
    expect(csv).not.toContain("'-223.5");
    expect(csv).not.toContain("'+25.0");
    expect(csv).toContain(",+25.0");

    // Non-numeric formula triggers (direct, space-prefixed, newline-prefixed) MUST be neutralized.
    expect(csv).toContain(`"'=HYPERLINK(""http://bad"")"`);
    expect(csv).toContain("' =CMD()");
    expect(csv).toContain(`"'\n=SUM(A1:A2)"`);
  });

  it("exports all 6 Cash Bridge rows in Cash Flow CSV and Currency Exposure in Visual Analytics CSV", () => {
    const cfCsv = serializeReportToCsv({
      kind: "cashflow",
      data: {
        baseCurrency: "USD",
        baseSymbol: "$",
        baseExponent: 2,
        dateFrom: "2026-01-01",
        dateTo: "2026-01-31",
        cashAccountLines: [],
        inflowCategories: [],
        outflowCategories: [],
        totalInflowMinor: 10000,
        totalOutflowMinor: 4000,
        netCashChangeMinor: 6000,
        operatingNetMinor: 5000,
        investingNetMinor: -1000,
        financingNetMinor: 2000,
        fxEffectMinor: -150,
        beginningCashMinor: 100000,
        endingCashMinor: 105850,
        missingFxCurrencies: [],
      },
    });
    expect(cfCsv).toContain("Cash Bridge,Operating Cash Flow,USD,50.00");
    expect(cfCsv).toContain("Cash Bridge,Investing Cash Flow,USD,-10.00");
    expect(cfCsv).toContain("Cash Bridge,Financing Cash Flow,USD,20.00");
    expect(cfCsv).toContain("Cash Bridge,FX Translation Effect on Cash,USD,-1.50");
    expect(cfCsv).toContain("Cash Bridge,Beginning Cash,USD,1000.00");
    expect(cfCsv).toContain("Cash Bridge,Ending Cash,USD,1058.50");

    const analyticsCsv = serializeReportToCsv({
      kind: "analytics",
      data: {
        baseCurrency: "USD",
        baseSymbol: "$",
        baseExponent: 2,
        dateFrom: "2026-01-01",
        dateTo: "2026-01-31",
        expenseBreakdown: [],
        dailySpending: [],
        currencyExposure: [
          {
            currencyCode: "EUR",
            symbol: "€",
            exponent: 2,
            assetsMinor: 50000,
            liabilitiesMinor: 0,
            tradingPositionMinor: 0,
            netNativeMinor: 50000,
            baseEquivalentMinor: 55000,
            latestRateDecimal: "1.1",
          },
        ],
        avgMonthlyBurnMinor: 10000,
        liquidAssetsMinor: 50000,
        runwayMonths: "5.0",
        missingFxCurrencies: [],
      },
    });
    expect(analyticsCsv).toContain("Currency Exposure,EUR,USD,550.00,Native: 500.00 EUR");
  });
});
