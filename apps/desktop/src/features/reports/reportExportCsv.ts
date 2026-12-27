import type {
  BalanceSheetReport_Serialize,
  CashFlowStatementReport_Serialize,
  IncomeStatementReport_Serialize,
  MultiPeriodPnlReport_Serialize,
  StatementLine_Serialize,
  TrialBalanceReport,
  VisualAnalyticsReport_Serialize,
} from "@/lib/bindings";
import { clampExponent } from "@/lib/money";
import type { ReportExportPayload } from "./reportExport";

export function formatMinorPlainDecimal(minor: number, exponent: number): string {
  if (!Number.isFinite(minor)) {
    return "0";
  }
  const safeExp = clampExponent(exponent);
  const raw = BigInt(Math.trunc(minor));
  const negative = raw < 0n;
  const abs = negative ? -raw : raw;
  const divisor = 10n ** BigInt(safeExp);
  const whole = abs / divisor;
  const frac = abs % divisor;
  const body =
    safeExp > 0
      ? `${whole.toString()}.${frac.toString().padStart(safeExp, "0")}`
      : whole.toString();
  return negative ? `-${body}` : body;
}

const CSV_FORMULA_PREFIX = /^[=+\-@\t\r]/;
const PLAIN_NUMERIC_STRING = /^[+-]?\d+(?:\.\d+)?$/;

function escapeCsvCell(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) {
    return "";
  }
  let text = String(value);
  if (typeof value === "string") {
    const trimmedStart = text.trimStart();
    const isPlainNumeric = PLAIN_NUMERIC_STRING.test(text.trim());
    if (
      !isPlainNumeric &&
      (CSV_FORMULA_PREFIX.test(text) || CSV_FORMULA_PREFIX.test(trimmedStart))
    ) {
      text = `'${text}`;
    }
  }
  if (/[",\r\n]/.test(text)) {
    return `"${text.replaceAll('"', '""')}"`;
  }
  return text;
}

function toCsvRow(cells: Array<string | number | boolean | null | undefined>): string {
  return cells.map(escapeCsvCell).join(",");
}

function statementLineNativeDecimal(line: StatementLine_Serialize): string {
  if (
    line.nativeMinor === null ||
    line.nativeExponent === null ||
    line.nativeExponent === undefined
  ) {
    return "";
  }
  return formatMinorPlainDecimal(line.nativeMinor, line.nativeExponent);
}

function serializeIncomeCsv(r: IncomeStatementReport_Serialize): string[] {
  const rows: string[] = [
    toCsvRow([
      "Section",
      "Account Path",
      "Group",
      "Native Currency",
      "Native Amount",
      "Base Currency",
      "Base Amount",
      "Prior Base Amount",
      "Delta %",
    ]),
  ];
  const pushLines = (section: string, lines: readonly StatementLine_Serialize[]) => {
    for (const line of lines) {
      rows.push(
        toCsvRow([
          section,
          line.path,
          line.groupPrefix,
          line.nativeCurrency ?? "",
          statementLineNativeDecimal(line),
          r.baseCurrency,
          formatMinorPlainDecimal(line.baseMinor, r.baseExponent),
          line.priorBaseMinor !== null
            ? formatMinorPlainDecimal(line.priorBaseMinor, r.baseExponent)
            : "",
          line.deltaPct ?? "",
        ]),
      );
    }
  };
  pushLines("Income", r.incomeLines);
  rows.push(
    toCsvRow([
      "Summary",
      "Total Income",
      "",
      "",
      "",
      r.baseCurrency,
      formatMinorPlainDecimal(r.totalIncomeMinor, r.baseExponent),
      "",
      "",
    ]),
  );
  pushLines("Expenses", r.expenseLines);
  rows.push(
    toCsvRow([
      "Summary",
      "Total Expenses",
      "",
      "",
      "",
      r.baseCurrency,
      formatMinorPlainDecimal(r.totalExpenseMinor, r.baseExponent),
      "",
      "",
    ]),
  );
  rows.push(
    toCsvRow([
      "Summary",
      "Net Income",
      "",
      "",
      "",
      r.baseCurrency,
      formatMinorPlainDecimal(r.netIncomeMinor, r.baseExponent),
      r.priorNetIncomeMinor !== null
        ? formatMinorPlainDecimal(r.priorNetIncomeMinor, r.baseExponent)
        : "",
      r.netIncomeDeltaPct ?? "",
    ]),
  );
  return rows;
}

function serializeBalanceCsv(r: BalanceSheetReport_Serialize): string[] {
  const rows: string[] = [
    toCsvRow([
      "Section",
      "Account Path",
      "Group",
      "Native Currency",
      "Native Amount",
      "Base Currency",
      "Base Amount",
    ]),
  ];
  const pushLines = (section: string, lines: readonly StatementLine_Serialize[]) => {
    for (const line of lines) {
      rows.push(
        toCsvRow([
          section,
          line.path,
          line.groupPrefix,
          line.nativeCurrency ?? "",
          statementLineNativeDecimal(line),
          r.baseCurrency,
          formatMinorPlainDecimal(line.baseMinor, r.baseExponent),
        ]),
      );
    }
  };
  const pushSummary = (section: string, label: string, amountMinor: number) => {
    rows.push(
      toCsvRow([
        section,
        label,
        "",
        "",
        "",
        r.baseCurrency,
        formatMinorPlainDecimal(amountMinor, r.baseExponent),
      ]),
    );
  };
  pushLines("Assets", r.assetLines);
  pushSummary("Summary", "Total Assets", r.totalAssetsMinor);
  pushLines("Liabilities", r.liabilityLines);
  pushSummary("Summary", "Total Liabilities", r.totalLiabilitiesMinor);
  pushLines("Equity", r.equityLines);
  pushSummary("Equity", "Virtual Retained Earnings (Prior Periods)", r.retainedEarningsMinor);
  pushSummary("Equity", "Current Period Net Income", r.currentPeriodNetIncomeMinor);
  pushSummary("Equity", "Currency Translation Adjustment", r.translationAdjustmentMinor);
  pushSummary("Summary", "Total Liabilities & Equity", r.totalLiabilitiesAndEquityMinor);
  return rows;
}

function serializeCashFlowCsv(r: CashFlowStatementReport_Serialize): string[] {
  const rows: string[] = [
    toCsvRow(["Section", "Account / Category", "Currency", "Amount", "Share %"]),
  ];
  for (const line of r.cashAccountLines) {
    rows.push(
      toCsvRow([
        "Cash Account Movement",
        line.path,
        r.baseCurrency,
        formatMinorPlainDecimal(line.baseMinor, r.baseExponent),
        "",
      ]),
    );
  }
  for (const item of r.inflowCategories) {
    rows.push(
      toCsvRow([
        "Inflow Category",
        item.pathPrefix,
        r.baseCurrency,
        formatMinorPlainDecimal(item.amountMinor, r.baseExponent),
        item.sharePct,
      ]),
    );
  }
  for (const item of r.outflowCategories) {
    rows.push(
      toCsvRow([
        "Outflow Category",
        item.pathPrefix,
        r.baseCurrency,
        formatMinorPlainDecimal(item.amountMinor, r.baseExponent),
        item.sharePct,
      ]),
    );
  }
  const summaryRows: Array<[string, string, number]> = [
    ["Summary", "Total Inflow", r.totalInflowMinor],
    ["Summary", "Total Outflow", r.totalOutflowMinor],
    ["Summary", "Net Cash Change", r.netCashChangeMinor],
    ["Cash Bridge", "Operating Cash Flow", r.operatingNetMinor],
    ["Cash Bridge", "Investing Cash Flow", r.investingNetMinor],
    ["Cash Bridge", "Financing Cash Flow", r.financingNetMinor],
    ["Cash Bridge", "FX Translation Effect on Cash", r.fxEffectMinor],
    ["Cash Bridge", "Beginning Cash", r.beginningCashMinor],
    ["Cash Bridge", "Ending Cash", r.endingCashMinor],
  ];
  for (const [section, label, amount] of summaryRows) {
    rows.push(
      toCsvRow([
        section,
        label,
        r.baseCurrency,
        formatMinorPlainDecimal(amount, r.baseExponent),
        "",
      ]),
    );
  }
  return rows;
}

function serializeTrialBalanceCsv(r: TrialBalanceReport): string[] {
  const rows: string[] = [
    toCsvRow(["Account Path", "Type", "System", "Currency", "Debit", "Credit", "Ending Balance"]),
  ];
  for (const row of r.rows) {
    rows.push(
      toCsvRow([
        row.path,
        row.accountType,
        row.isSystem ? "Yes" : "No",
        row.currencyCode,
        formatMinorPlainDecimal(row.debitMinor, row.exponent),
        formatMinorPlainDecimal(row.creditMinor, row.exponent),
        formatMinorPlainDecimal(row.endingBalanceMinor, row.exponent),
      ]),
    );
  }
  for (const total of r.totals) {
    rows.push(
      toCsvRow([
        `TOTAL (${total.currencyCode})`,
        "",
        "",
        total.currencyCode,
        formatMinorPlainDecimal(total.totalDebitMinor, total.exponent),
        formatMinorPlainDecimal(total.totalCreditMinor, total.exponent),
        total.balanced ? "BALANCED" : "IMBALANCE",
      ]),
    );
  }
  return rows;
}

function serializeAnalyticsCsv(r: VisualAnalyticsReport_Serialize): string[] {
  const rows: string[] = [toCsvRow(["Section", "Label", "Currency", "Amount", "Detail"])];
  rows.push(
    toCsvRow([
      "KPI",
      "Average Monthly Burn",
      r.baseCurrency,
      formatMinorPlainDecimal(r.avgMonthlyBurnMinor, r.baseExponent),
      "",
    ]),
  );
  rows.push(
    toCsvRow([
      "KPI",
      "Liquid Assets",
      r.baseCurrency,
      formatMinorPlainDecimal(r.liquidAssetsMinor, r.baseExponent),
      r.runwayMonths ? `Runway: ${r.runwayMonths} months` : "No net burn",
    ]),
  );
  for (const item of r.expenseBreakdown) {
    rows.push(
      toCsvRow([
        "Expense Breakdown",
        item.pathPrefix,
        r.baseCurrency,
        formatMinorPlainDecimal(item.amountMinor, r.baseExponent),
        `${item.sharePct}%`,
      ]),
    );
  }
  for (const day of r.dailySpending) {
    rows.push(
      toCsvRow([
        "Daily Spending",
        day.date,
        r.baseCurrency,
        formatMinorPlainDecimal(day.outflowMinor, r.baseExponent),
        "",
      ]),
    );
  }
  for (const exp of r.currencyExposure) {
    rows.push(
      toCsvRow([
        "Currency Exposure",
        exp.currencyCode,
        r.baseCurrency,
        exp.baseEquivalentMinor !== null
          ? formatMinorPlainDecimal(exp.baseEquivalentMinor, r.baseExponent)
          : "",
        `Native: ${formatMinorPlainDecimal(exp.netNativeMinor, exp.exponent)} ${exp.currencyCode}`,
      ]),
    );
  }
  return rows;
}

function serializeMultiPnlCsv(r: MultiPeriodPnlReport_Serialize): string[] {
  const rows: string[] = [
    toCsvRow(["Section", "Account Path", "Group", ...r.months, `Total (${r.baseCurrency})`]),
  ];
  const sum = (values: readonly number[]) => values.reduce((acc, v) => acc + v, 0);
  const fmt = (minor: number) => formatMinorPlainDecimal(minor, r.baseExponent);

  for (const row of r.incomeRows) {
    rows.push(
      toCsvRow([
        "Income",
        row.path,
        row.groupPrefix,
        ...row.monthlyMinors.map(fmt),
        fmt(row.totalMinor),
      ]),
    );
  }
  rows.push(
    toCsvRow([
      "Summary",
      "Total Income",
      "",
      ...r.monthlyIncomeTotals.map(fmt),
      fmt(sum(r.monthlyIncomeTotals)),
    ]),
  );
  for (const row of r.expenseRows) {
    rows.push(
      toCsvRow([
        "Expense",
        row.path,
        row.groupPrefix,
        ...row.monthlyMinors.map(fmt),
        fmt(row.totalMinor),
      ]),
    );
  }
  rows.push(
    toCsvRow([
      "Summary",
      "Total Expenses",
      "",
      ...r.monthlyExpenseTotals.map(fmt),
      fmt(sum(r.monthlyExpenseTotals)),
    ]),
  );
  rows.push(
    toCsvRow([
      "Summary",
      "Net Income",
      "",
      ...r.monthlyNetTotals.map(fmt),
      fmt(sum(r.monthlyNetTotals)),
    ]),
  );
  return rows;
}

export function serializeReportToCsv(payload: ReportExportPayload): string {
  switch (payload.kind) {
    case "income":
      return serializeIncomeCsv(payload.data).join("\n");
    case "balance":
      return serializeBalanceCsv(payload.data).join("\n");
    case "cashflow":
      return serializeCashFlowCsv(payload.data).join("\n");
    case "trial":
      return serializeTrialBalanceCsv(payload.data).join("\n");
    case "analytics":
      return serializeAnalyticsCsv(payload.data).join("\n");
    case "multi-pnl":
      return serializeMultiPnlCsv(payload.data).join("\n");
  }
}
