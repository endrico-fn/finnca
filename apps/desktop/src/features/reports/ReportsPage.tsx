import { useQuery } from "@tanstack/react-query";
import { Download, FileJson, GitCompareArrows } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PageBody, PageFrame, PageHeader, PageToolbar } from "@/components/shell";
import { Badge, Button, Input, Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui";
import { MissingFxBanner } from "@/features/currencies";
import { vaultSettingsQueryKey } from "@/features/ledger/queryKeys";
import { commands } from "@/lib/bindings";
import {
  getFiscalYearStartIsoDate,
  getMonthStartIsoDate,
  getTodayIsoDate,
  isValidIsoDate,
} from "@/lib/dates";
import { formatFinncaError } from "@/lib/format";
import { useSessionStore } from "@/stores/sessionStore";
import { useUiStore } from "@/stores/uiStore";
import { BalanceSheetTab } from "./BalanceSheetTab";
import { CashFlowTab } from "./CashFlowTab";
import { IncomeStatementTab } from "./IncomeStatementTab";
import {
  balanceSheetQueryKey,
  cashFlowStatementQueryKey,
  incomeStatementQueryKey,
  trialBalanceQueryKey,
  visualAnalyticsQueryKey,
} from "./queryKeys";
import {
  buildReportExportFilename,
  downloadTextFile,
  type ReportExportPayload,
  serializeReportToCsv,
  serializeReportToJson,
} from "./reportExport";
import { TrialBalanceTab } from "./TrialBalanceTab";
import { VisualAnalyticsTab } from "./VisualAnalyticsTab";

type ReportTabId = "income" | "balance" | "cashflow" | "trial" | "analytics";

function getQuarterStartIsoDate(isoDate: string): string {
  const safeDate = isValidIsoDate(isoDate) ? isoDate : getTodayIsoDate();
  const year = safeDate.slice(0, 4);
  const month = Number(safeDate.slice(5, 7));
  const qStartMonth = Math.floor((month - 1) / 3) * 3 + 1;
  return `${year}-${String(qStartMonth).padStart(2, "0")}-01`;
}

/**
 * Financial Statements & Visual Analytics Workbench hosting Income Statement,
 * Balance Sheet, Cash Flow, Trial Balance, Visual Analytics, and CSV/JSON export.
 */
export function ReportsPage() {
  const session = useSessionStore((state) => state.session);
  const privacyMode = useUiStore((state) => state.privacyMode);
  const setActiveRoute = useUiStore((state) => state.setActiveRoute);
  const openLedgerForAccount = useUiStore((state) => state.openLedgerForAccount);
  const pushToast = useUiStore((state) => state.pushToast);

  const vaultId = session?.vaultId;
  const [today] = useState<string>(() => getTodayIsoDate());

  const settingsQuery = useQuery({
    queryKey: vaultSettingsQueryKey(vaultId),
    enabled: Boolean(session),
    queryFn: async () => {
      const result = await commands.getSettings();
      if (result.status === "error") {
        throw new Error(formatFinncaError(result.error));
      }
      return result.data;
    },
  });

  const fiscalYearStartMonth = settingsQuery.data?.fiscalYearStartMonth ?? 1;

  const [activeTab, setActiveTab] = useState<ReportTabId>("income");
  const [dateFrom, setDateFrom] = useState<string>(() =>
    getFiscalYearStartIsoDate(today, fiscalYearStartMonth),
  );
  const [dateTo, setDateTo] = useState<string>(() => today);
  const [asOfDate, setAsOfDate] = useState<string>(() => today);
  const [comparePrior, setComparePrior] = useState<boolean>(false);
  const hasCustomDateRangeRef = useRef(false);

  useEffect(() => {
    if (!hasCustomDateRangeRef.current && settingsQuery.data?.fiscalYearStartMonth !== undefined) {
      setDateFrom(getFiscalYearStartIsoDate(today, settingsQuery.data.fiscalYearStartMonth));
    }
  }, [settingsQuery.data?.fiscalYearStartMonth, today]);

  const validRange = isValidIsoDate(dateFrom) && isValidIsoDate(dateTo) && dateFrom <= dateTo;
  const validAsOf = isValidIsoDate(asOfDate);

  const incomeQuery = useQuery({
    queryKey: incomeStatementQueryKey(vaultId, dateFrom, dateTo, comparePrior),
    enabled: activeTab === "income" && validRange,
    queryFn: async () => {
      const result = await commands.getIncomeStatement(dateFrom, dateTo, comparePrior);
      if (result.status === "error") {
        throw new Error(formatFinncaError(result.error));
      }
      return result.data;
    },
  });

  const balanceQuery = useQuery({
    queryKey: balanceSheetQueryKey(vaultId, asOfDate),
    enabled: activeTab === "balance" && validAsOf,
    queryFn: async () => {
      const result = await commands.getBalanceSheet(asOfDate);
      if (result.status === "error") {
        throw new Error(formatFinncaError(result.error));
      }
      return result.data;
    },
  });

  const cashFlowQuery = useQuery({
    queryKey: cashFlowStatementQueryKey(vaultId, dateFrom, dateTo),
    enabled: activeTab === "cashflow" && validRange,
    queryFn: async () => {
      const result = await commands.getCashFlowStatement(dateFrom, dateTo);
      if (result.status === "error") {
        throw new Error(formatFinncaError(result.error));
      }
      return result.data;
    },
  });

  const trialQuery = useQuery({
    queryKey: trialBalanceQueryKey(vaultId, asOfDate),
    enabled: activeTab === "trial" && validAsOf,
    queryFn: async () => {
      const result = await commands.getTrialBalance(asOfDate);
      if (result.status === "error") {
        throw new Error(formatFinncaError(result.error));
      }
      return result.data;
    },
  });

  const analyticsQuery = useQuery({
    queryKey: visualAnalyticsQueryKey(vaultId, dateFrom, dateTo),
    enabled: activeTab === "analytics" && validRange,
    queryFn: async () => {
      const result = await commands.getVisualAnalytics(dateFrom, dateTo);
      if (result.status === "error") {
        throw new Error(formatFinncaError(result.error));
      }
      return result.data;
    },
  });

  const handleDateFromChange = useCallback((value: string) => {
    hasCustomDateRangeRef.current = true;
    setDateFrom(value);
  }, []);

  const handleDateToChange = useCallback((value: string) => {
    hasCustomDateRangeRef.current = true;
    setDateTo(value);
  }, []);

  const handleApplyPreset = useCallback(
    (preset: "MTD" | "QTD" | "YTD") => {
      hasCustomDateRangeRef.current = true;
      const currentToday = getTodayIsoDate();
      setDateTo(currentToday);
      if (preset === "MTD") {
        setDateFrom(getMonthStartIsoDate(currentToday));
      } else if (preset === "QTD") {
        setDateFrom(getQuarterStartIsoDate(currentToday));
      } else {
        setDateFrom(getFiscalYearStartIsoDate(currentToday, fiscalYearStartMonth));
      }
    },
    [fiscalYearStartMonth],
  );

  const activeExportPayload = useMemo<ReportExportPayload | null>(() => {
    switch (activeTab) {
      case "income":
        return incomeQuery.data ? { kind: "income", data: incomeQuery.data } : null;
      case "balance":
        return balanceQuery.data ? { kind: "balance", data: balanceQuery.data } : null;
      case "cashflow":
        return cashFlowQuery.data ? { kind: "cashflow", data: cashFlowQuery.data } : null;
      case "trial":
        return trialQuery.data ? { kind: "trial", data: trialQuery.data } : null;
      case "analytics":
        return analyticsQuery.data ? { kind: "analytics", data: analyticsQuery.data } : null;
    }
  }, [
    activeTab,
    incomeQuery.data,
    balanceQuery.data,
    cashFlowQuery.data,
    trialQuery.data,
    analyticsQuery.data,
  ]);

  const missingFxCurrencies = useMemo(() => {
    switch (activeTab) {
      case "income":
        return incomeQuery.data?.missingFxCurrencies ?? [];
      case "balance":
        return balanceQuery.data?.missingFxCurrencies ?? [];
      case "cashflow":
        return cashFlowQuery.data?.missingFxCurrencies ?? [];
      case "trial":
        return [];
      case "analytics":
        return analyticsQuery.data?.missingFxCurrencies ?? [];
    }
  }, [activeTab, incomeQuery.data, balanceQuery.data, cashFlowQuery.data, analyticsQuery.data]);

  const handleExport = (format: "csv" | "json") => {
    if (!activeExportPayload) {
      return;
    }
    const filename = buildReportExportFilename(activeExportPayload, format);
    const content =
      format === "csv"
        ? serializeReportToCsv(activeExportPayload)
        : serializeReportToJson(activeExportPayload);
    const mimeType =
      format === "csv" ? "text/csv;charset=utf-8;" : "application/json;charset=utf-8;";

    downloadTextFile(filename, content, mimeType);
    pushToast({
      tone: "positive",
      title: `Exported ${format.toUpperCase()}`,
      description: filename,
    });
  };

  const usesPeriodRange =
    activeTab === "income" || activeTab === "cashflow" || activeTab === "analytics";
  const showDateRangeWarning = (usesPeriodRange && !validRange) || (!usesPeriodRange && !validAsOf);

  return (
    <PageFrame>
      <PageHeader>
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-[15px] font-semibold leading-tight tracking-tight text-ink">
              Reports
            </h1>
            {session?.baseCurrency && (
              <Badge tone="accent" mono size="xs">
                {session.baseCurrency}
              </Badge>
            )}
          </div>
          <p className="mt-0.5 text-[11px] text-ink-muted">
            Double-entry financial statements, trial balance verification, and visual analytics.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={!activeExportPayload}
            leftIcon={<Download className="h-3.5 w-3.5" />}
            onClick={() => handleExport("csv")}
          >
            Export CSV
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={!activeExportPayload}
            leftIcon={<FileJson className="h-3.5 w-3.5" />}
            onClick={() => handleExport("json")}
          >
            Export JSON
          </Button>
        </div>
      </PageHeader>

      <Tabs
        value={activeTab}
        onValueChange={(value) => setActiveTab(value as ReportTabId)}
        className="flex min-h-0 flex-1 flex-col overflow-hidden"
      >
        <PageToolbar
          className="py-2"
          innerClassName="flex flex-wrap items-center justify-between gap-2.5"
        >
          <TabsList
            variant="segmented"
            aria-label="Financial statement views"
            className="h-7 p-0.5"
          >
            <TabsTrigger value="income" className="h-6 px-2.5 text-[11px]">
              Income Statement
            </TabsTrigger>
            <TabsTrigger value="balance" className="h-6 px-2.5 text-[11px]">
              Balance Sheet
            </TabsTrigger>
            <TabsTrigger value="cashflow" className="h-6 px-2.5 text-[11px]">
              Cash Flow
            </TabsTrigger>
            <TabsTrigger value="trial" className="h-6 px-2.5 text-[11px]">
              Trial Balance
            </TabsTrigger>
            <TabsTrigger value="analytics" className="h-6 px-2.5 text-[11px]">
              Visual Analytics
            </TabsTrigger>
          </TabsList>

          <div className="flex flex-wrap items-center gap-2">
            {usesPeriodRange ? (
              <>
                <div className="flex items-center gap-1.5">
                  <span
                    aria-hidden="true"
                    className="font-mono text-[10px] uppercase tracking-wider text-ink-muted"
                  >
                    From
                  </span>
                  <Input
                    id="reports-date-from"
                    aria-label="From Date"
                    type="date"
                    inputSize="sm"
                    mono
                    value={dateFrom}
                    onChange={(event) => handleDateFromChange(event.target.value)}
                    containerClassName="w-[128px]"
                  />
                </div>
                <div className="flex items-center gap-1.5">
                  <span
                    aria-hidden="true"
                    className="font-mono text-[10px] uppercase tracking-wider text-ink-muted"
                  >
                    To
                  </span>
                  <Input
                    id="reports-date-to"
                    aria-label="To Date"
                    type="date"
                    inputSize="sm"
                    mono
                    value={dateTo}
                    onChange={(event) => handleDateToChange(event.target.value)}
                    containerClassName="w-[128px]"
                  />
                </div>
                <div className="inline-flex items-center rounded-xs border border-hairline bg-canvas p-0.5">
                  {(["MTD", "QTD", "YTD"] as const).map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => handleApplyPreset(preset)}
                      className="h-6 rounded-xs px-2 font-mono text-[10px] font-medium text-ink-secondary transition-colors hover:bg-hover hover:text-ink cursor-pointer"
                    >
                      {preset}
                    </button>
                  ))}
                </div>
                {activeTab === "income" && (
                  <Button
                    type="button"
                    size="xs"
                    variant={comparePrior ? "primary" : "secondary"}
                    aria-pressed={comparePrior}
                    leftIcon={<GitCompareArrows className="h-3 w-3" />}
                    onClick={() => setComparePrior((prev) => !prev)}
                  >
                    Compare Prior Period
                  </Button>
                )}
              </>
            ) : (
              <div className="flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className="font-mono text-[10px] uppercase tracking-wider text-ink-muted"
                >
                  As of
                </span>
                <Input
                  id="reports-as-of-date"
                  aria-label="As of Date"
                  type="date"
                  inputSize="sm"
                  mono
                  value={asOfDate}
                  onChange={(event) => setAsOfDate(event.target.value)}
                  containerClassName="w-[128px]"
                />
              </div>
            )}
          </div>
        </PageToolbar>

        <PageBody scroll="panel" className="py-4" innerClassName="flex flex-col gap-3.5">
          <MissingFxBanner
            currencies={missingFxCurrencies}
            onOpenCurrencies={() => setActiveRoute("currencies")}
          />

          {showDateRangeWarning && (
            <div
              role="alert"
              className="rounded-xs border border-warning-border bg-warning-subtle px-3.5 py-2 text-xs text-warning"
            >
              {usesPeriodRange
                ? "Enter valid YYYY-MM-DD dates where From Date is on or before To Date."
                : "Enter a valid YYYY-MM-DD As of Date."}
            </div>
          )}

          <TabsContent value="income" className="mt-0">
            <IncomeStatementTab
              report={incomeQuery.data}
              isLoading={incomeQuery.isLoading}
              isError={incomeQuery.isError}
              errorMessage={
                incomeQuery.error instanceof Error ? incomeQuery.error.message : undefined
              }
              onRetry={() => void incomeQuery.refetch()}
              comparePrior={comparePrior}
              privacyMode={privacyMode}
              onDrilldownPath={openLedgerForAccount}
            />
          </TabsContent>

          <TabsContent value="balance" className="mt-0">
            <BalanceSheetTab
              report={balanceQuery.data}
              isLoading={balanceQuery.isLoading}
              isError={balanceQuery.isError}
              errorMessage={
                balanceQuery.error instanceof Error ? balanceQuery.error.message : undefined
              }
              onRetry={() => void balanceQuery.refetch()}
              privacyMode={privacyMode}
              onDrilldownPath={openLedgerForAccount}
            />
          </TabsContent>

          <TabsContent value="cashflow" className="mt-0">
            <CashFlowTab
              report={cashFlowQuery.data}
              isLoading={cashFlowQuery.isLoading}
              isError={cashFlowQuery.isError}
              errorMessage={
                cashFlowQuery.error instanceof Error ? cashFlowQuery.error.message : undefined
              }
              onRetry={() => void cashFlowQuery.refetch()}
              privacyMode={privacyMode}
              onDrilldownPath={openLedgerForAccount}
            />
          </TabsContent>

          <TabsContent value="trial" className="mt-0">
            <TrialBalanceTab
              report={trialQuery.data}
              isLoading={trialQuery.isLoading}
              isError={trialQuery.isError}
              errorMessage={
                trialQuery.error instanceof Error ? trialQuery.error.message : undefined
              }
              onRetry={() => void trialQuery.refetch()}
              privacyMode={privacyMode}
              onDrilldownPath={openLedgerForAccount}
            />
          </TabsContent>

          <TabsContent value="analytics" className="mt-0">
            <VisualAnalyticsTab
              report={analyticsQuery.data}
              isLoading={analyticsQuery.isLoading}
              isError={analyticsQuery.isError}
              errorMessage={
                analyticsQuery.error instanceof Error ? analyticsQuery.error.message : undefined
              }
              onRetry={() => void analyticsQuery.refetch()}
              dateFrom={dateFrom}
              dateTo={dateTo}
              privacyMode={privacyMode}
            />
          </TabsContent>
        </PageBody>
      </Tabs>
    </PageFrame>
  );
}
