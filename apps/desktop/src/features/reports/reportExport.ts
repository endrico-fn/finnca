import type {
  BalanceSheetReport_Serialize,
  CashFlowStatementReport_Serialize,
  IncomeStatementReport_Serialize,
  MultiPeriodPnlReport_Serialize,
  TrialBalanceReport,
  VisualAnalyticsReport_Serialize,
} from "@/lib/bindings";

export { formatMinorPlainDecimal, serializeReportToCsv } from "./reportExportCsv";

export type ReportExportPayload =
  | { kind: "income"; data: IncomeStatementReport_Serialize }
  | { kind: "multi-pnl"; data: MultiPeriodPnlReport_Serialize }
  | { kind: "balance"; data: BalanceSheetReport_Serialize }
  | { kind: "cashflow"; data: CashFlowStatementReport_Serialize }
  | { kind: "trial"; data: TrialBalanceReport }
  | { kind: "analytics"; data: VisualAnalyticsReport_Serialize };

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
