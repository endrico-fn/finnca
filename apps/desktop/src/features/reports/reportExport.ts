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

export type ReportExportPayload =
  | { kind: "income"; data: IncomeStatementReport_Serialize }
  | { kind: "multi-pnl"; data: MultiPeriodPnlReport_Serialize }
  | { kind: "balance"; data: BalanceSheetReport_Serialize }
  | { kind: "cashflow"; data: CashFlowStatementReport_Serialize }
  | { kind: "trial"; data: TrialBalanceReport }
  | { kind: "analytics"; data: VisualAnalyticsReport_Serialize };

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

function escapeCsvCell(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) {
    return "";
  }
  let text = String(value);
  // Spreadsheet formula injection guard: only strings can carry a formula prefix;
  // numeric cells (e.g. negative amounts) stay numeric.
  if (typeof value === "string" && CSV_FORMULA_PREFIX.test(text)) {
    text = `'${text}`;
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

export function serializeReportToCsv(payload: ReportExportPayload): string {
  const rows: string[] = [];

  switch (payload.kind) {
    case "income": {
      const r = payload.data;
      rows.push(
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
      );
      for (const line of r.incomeLines) {
        rows.push(
          toCsvRow([
            "Income",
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
      for (const line of r.expenseLines) {
        rows.push(
          toCsvRow([
            "Expenses",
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
      break;
    }

    case "balance": {
      const r = payload.data;
      rows.push(
        toCsvRow([
          "Section",
          "Account Path",
          "Group",
          "Native Currency",
          "Native Amount",
          "Base Currency",
          "Base Amount",
        ]),
      );
      for (const line of r.assetLines) {
        rows.push(
          toCsvRow([
            "Assets",
            line.path,
            line.groupPrefix,
            line.nativeCurrency ?? "",
            statementLineNativeDecimal(line),
            r.baseCurrency,
            formatMinorPlainDecimal(line.baseMinor, r.baseExponent),
          ]),
        );
      }
      rows.push(
        toCsvRow([
          "Summary",
          "Total Assets",
          "",
          "",
          "",
          r.baseCurrency,
          formatMinorPlainDecimal(r.totalAssetsMinor, r.baseExponent),
        ]),
      );
      for (const line of r.liabilityLines) {
        rows.push(
          toCsvRow([
            "Liabilities",
            line.path,
            line.groupPrefix,
            line.nativeCurrency ?? "",
            statementLineNativeDecimal(line),
            r.baseCurrency,
            formatMinorPlainDecimal(line.baseMinor, r.baseExponent),
          ]),
        );
      }
      rows.push(
        toCsvRow([
          "Summary",
          "Total Liabilities",
          "",
          "",
          "",
          r.baseCurrency,
          formatMinorPlainDecimal(r.totalLiabilitiesMinor, r.baseExponent),
        ]),
      );
      for (const line of r.equityLines) {
        rows.push(
          toCsvRow([
            "Equity",
            line.path,
            line.groupPrefix,
            line.nativeCurrency ?? "",
            statementLineNativeDecimal(line),
            r.baseCurrency,
            formatMinorPlainDecimal(line.baseMinor, r.baseExponent),
          ]),
        );
      }
      rows.push(
        toCsvRow([
          "Equity",
          "Virtual Retained Earnings (Prior Periods)",
          "",
          "",
          "",
          r.baseCurrency,
          formatMinorPlainDecimal(r.retainedEarningsMinor, r.baseExponent),
        ]),
      );
      rows.push(
        toCsvRow([
          "Equity",
          "Current Period Net Income",
          "",
          "",
          "",
          r.baseCurrency,
          formatMinorPlainDecimal(r.currentPeriodNetIncomeMinor, r.baseExponent),
        ]),
      );
      rows.push(
        toCsvRow([
          "Equity",
          "Currency Translation Adjustment",
          "",
          "",
          "",
          r.baseCurrency,
          formatMinorPlainDecimal(r.translationAdjustmentMinor, r.baseExponent),
        ]),
      );
      rows.push(
        toCsvRow([
          "Summary",
          "Total Liabilities & Equity",
          "",
          "",
          "",
          r.baseCurrency,
          formatMinorPlainDecimal(r.totalLiabilitiesAndEquityMinor, r.baseExponent),
        ]),
      );
      break;
    }

    case "cashflow": {
      const r = payload.data;
      rows.push(toCsvRow(["Section", "Account / Category", "Currency", "Amount", "Share %"]));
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
      rows.push(
        toCsvRow([
          "Summary",
          "Total Inflow",
          r.baseCurrency,
          formatMinorPlainDecimal(r.totalInflowMinor, r.baseExponent),
          "",
        ]),
      );
      rows.push(
        toCsvRow([
          "Summary",
          "Total Outflow",
          r.baseCurrency,
          formatMinorPlainDecimal(r.totalOutflowMinor, r.baseExponent),
          "",
        ]),
      );
      rows.push(
        toCsvRow([
          "Summary",
          "Net Cash Change",
          r.baseCurrency,
          formatMinorPlainDecimal(r.netCashChangeMinor, r.baseExponent),
          "",
        ]),
      );
      break;
    }

    case "trial": {
      const r = payload.data;
      rows.push(
        toCsvRow([
          "Account Path",
          "Type",
          "System",
          "Currency",
          "Debit",
          "Credit",
          "Ending Balance",
        ]),
      );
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
      break;
    }

    case "analytics": {
      const r = payload.data;
      rows.push(toCsvRow(["Section", "Label", "Currency", "Amount", "Detail"]));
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
      break;
    }

    case "multi-pnl": {
      const r = payload.data;
      rows.push(
        toCsvRow(["Section", "Account Path", "Group", ...r.months, `Total (${r.baseCurrency})`]),
      );
      for (const row of r.incomeRows) {
        rows.push(
          toCsvRow([
            "Income",
            row.path,
            row.groupPrefix,
            ...row.monthlyMinors.map((minor) => formatMinorPlainDecimal(minor, r.baseExponent)),
            formatMinorPlainDecimal(row.totalMinor, r.baseExponent),
          ]),
        );
      }
      rows.push(
        toCsvRow([
          "Summary",
          "Total Income",
          "",
          ...r.monthlyIncomeTotals.map((minor) => formatMinorPlainDecimal(minor, r.baseExponent)),
          formatMinorPlainDecimal(
            r.monthlyIncomeTotals.reduce((acc, v) => acc + v, 0),
            r.baseExponent,
          ),
        ]),
      );
      for (const row of r.expenseRows) {
        rows.push(
          toCsvRow([
            "Expense",
            row.path,
            row.groupPrefix,
            ...row.monthlyMinors.map((minor) => formatMinorPlainDecimal(minor, r.baseExponent)),
            formatMinorPlainDecimal(row.totalMinor, r.baseExponent),
          ]),
        );
      }
      rows.push(
        toCsvRow([
          "Summary",
          "Total Expenses",
          "",
          ...r.monthlyExpenseTotals.map((minor) => formatMinorPlainDecimal(minor, r.baseExponent)),
          formatMinorPlainDecimal(
            r.monthlyExpenseTotals.reduce((acc, v) => acc + v, 0),
            r.baseExponent,
          ),
        ]),
      );
      rows.push(
        toCsvRow([
          "Summary",
          "Net Income",
          "",
          ...r.monthlyNetTotals.map((minor) => formatMinorPlainDecimal(minor, r.baseExponent)),
          formatMinorPlainDecimal(
            r.monthlyNetTotals.reduce((acc, v) => acc + v, 0),
            r.baseExponent,
          ),
        ]),
      );
      break;
    }
  }

  return rows.join("\n");
}

export function serializeReportToJson(payload: ReportExportPayload): string {
  return JSON.stringify(payload.data, null, 2);
}

export function buildReportExportFilename(
  payload: ReportExportPayload,
  extension: "csv" | "json",
): string {
  switch (payload.kind) {
    case "income":
      return `finnca-income-statement-${payload.data.dateFrom}-to-${payload.data.dateTo}.${extension}`;
    case "multi-pnl":
      return `finnca-monthly-pnl-${payload.data.dateFrom}-to-${payload.data.dateTo}.${extension}`;
    case "balance":
      return `finnca-balance-sheet-${payload.data.asOfDate}.${extension}`;
    case "cashflow":
      return `finnca-cash-flow-${payload.data.dateFrom}-to-${payload.data.dateTo}.${extension}`;
    case "trial":
      return `finnca-trial-balance-${payload.data.asOfDate}.${extension}`;
    case "analytics":
      return `finnca-visual-analytics-${payload.data.dateFrom}-to-${payload.data.dateTo}.${extension}`;
  }
}

export function downloadTextFile(filename: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = "none";
  document.body.appendChild(anchor);
  try {
    anchor.click();
  } finally {
    anchor.remove();
    URL.revokeObjectURL(url);
  }
}
