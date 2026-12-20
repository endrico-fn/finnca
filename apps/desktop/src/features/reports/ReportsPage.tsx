import { useQuery } from "@tanstack/react-query";
import {
  Download,
  EyeOff,
  FileJson,
  GitCompareArrows,
  Layers,
  Printer,
  Search,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PageBody, PageFrame, PageHeader, PageToolbar } from "@/components/shell";
import {
  Badge,
  Button,
  DateInput,
  Input,
  SegmentedControl,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui";
import { MissingFxBanner } from "@/features/currencies";
import { vaultSettingsQueryKey } from "@/features/ledger/queryKeys";
import { useVaultAccounts, useVaultCurrencies, useVaultTags } from "@/hooks/useVaultQueries";
import { commands } from "@/lib/bindings";
import {
  getFiscalYearStartIsoDate,
  getMonthStartIsoDate,
  getTodayIsoDate,
  isValidIsoDate,
} from "@/lib/dates";
import { formatFinncaError } from "@/lib/format";
import { useSessionStore } from "@/stores/sessionStore";
import { type DrilldownDateRange, useUiStore } from "@/stores/uiStore";
import { BalanceSheetTab } from "./BalanceSheetTab";
import { CashFlowTab } from "./CashFlowTab";
import {
  INCOME_VIEW_MODE_OPTIONS,
  IncomeStatementTab,
  type IncomeViewMode,
} from "./IncomeStatementTab";
import {
  balanceSheetQueryKey,
  cashFlowStatementQueryKey,
  incomeStatementQueryKey,
  multiPeriodIncomeQueryKey,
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

export function ReportsPage() {
  const session = useSessionStore((state) => state.session);
  const privacyMode = useUiStore((state) => state.privacyMode);
  const setActiveRoute = useUiStore((state) => state.setActiveRoute);
  const openAccountRegister = useUiStore((state) => state.openAccountRegister);
  const openLedgerForAccount = useUiStore((state) => state.openLedgerForAccount);
  const pushToast = useUiStore((state) => state.pushToast);

  const vaultId = session?.vaultId;
  const [today] = useState<string>(() => getTodayIsoDate());

  const accountsQuery = useVaultAccounts();
  const tagsQuery = useVaultTags();
  const currenciesQuery = useVaultCurrencies();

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
  const [incomeViewMode, setIncomeViewMode] = useState<IncomeViewMode>("summary");
  const [dateFrom, setDateFrom] = useState<string>(() =>
    getFiscalYearStartIsoDate(today, fiscalYearStartMonth),
  );
  const [dateTo, setDateTo] = useState<string>(() => today);
  const [asOfDate, setAsOfDate] = useState<string>(() => today);
  const [comparePrior, setComparePrior] = useState<boolean>(false);
  const [selectedTag, setSelectedTag] = useState<string>("__ALL__");
  const [selectedCurrency, setSelectedCurrency] = useState<string>("__ALL__");
  const [statementSearch, setStatementSearch] = useState<string>("");
  const [groupByParent, setGroupByParent] = useState<boolean>(false);
  const [hideZeroBalances, setHideZeroBalances] = useState<boolean>(false);
  const hasCustomDateRangeRef = useRef(false);

  const activeTagFilter = selectedTag === "__ALL__" ? null : selectedTag;
  const activeCurrencyFilter = selectedCurrency === "__ALL__" ? null : selectedCurrency;

  useEffect(() => {
    if (!hasCustomDateRangeRef.current && settingsQuery.data?.fiscalYearStartMonth !== undefined) {
      setDateFrom(getFiscalYearStartIsoDate(today, settingsQuery.data.fiscalYearStartMonth));
    }
  }, [settingsQuery.data?.fiscalYearStartMonth, today]);

  const validRange = isValidIsoDate(dateFrom) && isValidIsoDate(dateTo) && dateFrom <= dateTo;
  const validAsOf = isValidIsoDate(asOfDate);

  const incomeQuery = useQuery({
    queryKey: incomeStatementQueryKey(
      vaultId,
      dateFrom,
      dateTo,
      comparePrior,
      activeTagFilter,
      activeCurrencyFilter,
    ),
    enabled: activeTab === "income" && incomeViewMode === "summary" && validRange,
    queryFn: async () => {
      const result = await commands.getIncomeStatementFiltered(
        dateFrom,
        dateTo,
        comparePrior,
        activeTagFilter,
        activeCurrencyFilter,
      );
      if (result.status === "error") {
        throw new Error(formatFinncaError(result.error));
      }
      return result.data;
    },
  });

  const multiPnlQuery = useQuery({
    queryKey: multiPeriodIncomeQueryKey(
      vaultId,
      dateFrom,
      dateTo,
      activeTagFilter,
      activeCurrencyFilter,
    ),
    enabled: activeTab === "income" && incomeViewMode === "monthly" && validRange,
    queryFn: async () => {
      const result = await commands.getMultiPeriodIncomeStatement(
        dateFrom,
        dateTo,
        activeTagFilter,
        activeCurrencyFilter,
      );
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
    queryKey: cashFlowStatementQueryKey(
      vaultId,
      dateFrom,
      dateTo,
      activeTagFilter,
      activeCurrencyFilter,
    ),
    enabled: activeTab === "cashflow" && validRange,
    queryFn: async () => {
      const result = await commands.getCashFlowStatementFiltered(
        dateFrom,
        dateTo,
        activeTagFilter,
        activeCurrencyFilter,
      );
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
    queryKey: visualAnalyticsQueryKey(
      vaultId,
      dateFrom,
      dateTo,
      activeTagFilter,
      activeCurrencyFilter,
    ),
    enabled: activeTab === "analytics" && validRange,
    queryFn: async () => {
      const result = await commands.getVisualAnalyticsFiltered(
        dateFrom,
        dateTo,
        activeTagFilter,
        activeCurrencyFilter,
      );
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
        if (incomeViewMode === "monthly") {
          return multiPnlQuery.data ? { kind: "multi-pnl", data: multiPnlQuery.data } : null;
        }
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
    incomeViewMode,
    incomeQuery.data,
    multiPnlQuery.data,
    balanceQuery.data,
    cashFlowQuery.data,
    trialQuery.data,
    analyticsQuery.data,
  ]);

  const missingFxCurrencies = useMemo(() => {
    switch (activeTab) {
      case "income":
        return incomeViewMode === "monthly"
          ? (multiPnlQuery.data?.missingFxCurrencies ?? [])
          : (incomeQuery.data?.missingFxCurrencies ?? []);
      case "balance":
        return balanceQuery.data?.missingFxCurrencies ?? [];
      case "cashflow":
        return cashFlowQuery.data?.missingFxCurrencies ?? [];
      case "trial":
        return [];
      case "analytics":
        return analyticsQuery.data?.missingFxCurrencies ?? [];
    }
  }, [
    activeTab,
    incomeViewMode,
    incomeQuery.data,
    multiPnlQuery.data,
    balanceQuery.data,
    cashFlowQuery.data,
    analyticsQuery.data,
  ]);

  const accountsByPath = useMemo(() => {
    const map = new Map<string, string>();
    for (const acc of accountsQuery.data ?? []) {
      map.set(acc.path, acc.id);
    }
    return map;
  }, [accountsQuery.data]);

  const usesPeriodRange =
    activeTab === "income" || activeTab === "cashflow" || activeTab === "analytics";

  const handleDrilldownPath = useCallback(
    (accountPath: string) => {
      const range: DrilldownDateRange | null = usesPeriodRange
        ? validRange
          ? { dateFrom, dateTo }
          : null
        : validAsOf
          ? { dateFrom: "", dateTo: asOfDate }
          : null;
      const exactAccountId = accountsByPath.get(accountPath);
      if (exactAccountId) {
        openAccountRegister(exactAccountId, range);
        return;
      }
      openLedgerForAccount(accountPath, range);
    },
    [
      accountsByPath,
      asOfDate,
      dateFrom,
      dateTo,
      openAccountRegister,
      openLedgerForAccount,
      usesPeriodRange,
      validAsOf,
      validRange,
    ],
  );

  const handleExport = async (format: "csv" | "json") => {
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

    try {
      const saveChoice = await commands.pickSaveFile({
        title: `Export ${format.toUpperCase()} Report`,
        defaultName: filename,
        filters: [
          {
            name: format === "csv" ? "CSV Report" : "JSON Report",
            extensions: [format],
          },
        ],
      });
      if (saveChoice.status === "error") {
        pushToast({
          tone: "negative",
          title: `Export ${format.toUpperCase()} failed`,
          description: formatFinncaError(saveChoice.error),
        });
        return;
      }
      if (!saveChoice.data) {
        return;
      }
      const written = await commands.exportTextFile(saveChoice.data, content);
      if (written.status === "error") {
        pushToast({
          tone: "negative",
          title: `Export ${format.toUpperCase()} failed`,
          description: formatFinncaError(written.error),
        });
        return;
      }
      pushToast({
        tone: "positive",
        title: `Exported ${format.toUpperCase()}`,
        description: written.data,
      });
      return;
    } catch {
      downloadTextFile(filename, content, mimeType);
      pushToast({
        tone: "positive",
        title: `Exported ${format.toUpperCase()}`,
        description: filename,
      });
    }
  };

  const supportsStatementControls = activeTab === "income" || activeTab === "balance";
  const showDateRangeWarning = (usesPeriodRange && !validRange) || (!usesPeriodRange && !validAsOf);
  const tagOptions = tagsQuery.data ?? [];
  const activeCurrencies = currenciesQuery.data ?? [];

  return (
    <TooltipProvider delayDuration={200}>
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

          <div className="no-print flex flex-wrap items-center gap-1.5">
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  aria-label="Print"
                  className="h-7 w-7 px-0"
                  onClick={() => window.print()}
                >
                  <Printer aria-hidden="true" className="h-3.5 w-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Print report</TooltipContent>
            </Tooltip>
            <Button
              type="button"
              variant="secondary"
              size="xs"
              disabled={!activeExportPayload}
              leftIcon={<Download className="h-3.5 w-3.5" />}
              onClick={() => void handleExport("csv")}
            >
              Export CSV
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="xs"
              disabled={!activeExportPayload}
              leftIcon={<FileJson className="h-3.5 w-3.5" />}
              onClick={() => void handleExport("json")}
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
          <PageToolbar innerClassName="flex flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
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

              {activeTab === "income" && (
                <SegmentedControl
                  ariaLabel="Income statement layout"
                  options={INCOME_VIEW_MODE_OPTIONS}
                  value={incomeViewMode}
                  onValueChange={setIncomeViewMode}
                />
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                {supportsStatementControls && (
                  <>
                    <Input
                      inputSize="sm"
                      mono
                      value={statementSearch}
                      onChange={(event) => setStatementSearch(event.target.value)}
                      placeholder="Filter path..."
                      aria-label="Filter statement accounts"
                      containerClassName="w-[144px]"
                      leadingSlot={<Search aria-hidden="true" className="h-3 w-3" />}
                      trailingSlot={
                        statementSearch.length > 0 ? (
                          <button
                            type="button"
                            aria-label="Clear statement filter"
                            onClick={() => setStatementSearch("")}
                            className="inline-flex h-4 w-4 items-center justify-center rounded-xs text-ink-muted hover:text-ink cursor-pointer"
                          >
                            <X aria-hidden="true" className="h-3 w-3" />
                          </button>
                        ) : undefined
                      }
                    />
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Button
                          type="button"
                          size="xs"
                          variant={groupByParent ? "primary" : "secondary"}
                          aria-label="Group"
                          aria-pressed={groupByParent}
                          className="h-7 w-7 px-0"
                          onClick={() => setGroupByParent((prev) => !prev)}
                        >
                          <Layers aria-hidden="true" className="h-3.5 w-3.5" />
                        </Button>
                      </TooltipTrigger>
                      <TooltipContent>Group by parent path</TooltipContent>
                    </Tooltip>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Button
                          type="button"
                          size="xs"
                          variant={hideZeroBalances ? "primary" : "secondary"}
                          aria-label="Hide Zero"
                          aria-pressed={hideZeroBalances}
                          className="h-7 w-7 px-0"
                          onClick={() => setHideZeroBalances((prev) => !prev)}
                        >
                          <EyeOff aria-hidden="true" className="h-3.5 w-3.5" />
                        </Button>
                      </TooltipTrigger>
                      <TooltipContent>Hide zero-balance accounts</TooltipContent>
                    </Tooltip>
                  </>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {usesPeriodRange ? (
                  <>
                    <div className="flex items-center gap-1.5">
                      <span
                        aria-hidden="true"
                        className="font-mono text-[10px] uppercase tracking-wider text-ink-muted"
                      >
                        From
                      </span>
                      <DateInput
                        id="reports-date-from"
                        ariaLabel="From Date"
                        inputSize="sm"
                        value={dateFrom}
                        onValueChange={handleDateFromChange}
                        containerClassName="w-[126px]"
                      />
                    </div>
                    <div className="flex items-center gap-1.5">
                      <span
                        aria-hidden="true"
                        className="font-mono text-[10px] uppercase tracking-wider text-ink-muted"
                      >
                        To
                      </span>
                      <DateInput
                        id="reports-date-to"
                        ariaLabel="To Date"
                        inputSize="sm"
                        value={dateTo}
                        onValueChange={handleDateToChange}
                        containerClassName="w-[126px]"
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
                    {activeTab === "income" && incomeViewMode === "summary" && (
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <Button
                            type="button"
                            size="xs"
                            variant={comparePrior ? "primary" : "secondary"}
                            aria-label="Compare Prior Period"
                            aria-pressed={comparePrior}
                            className="h-7 w-7 px-0"
                            onClick={() => setComparePrior((prev) => !prev)}
                          >
                            <GitCompareArrows aria-hidden="true" className="h-3.5 w-3.5" />
                          </Button>
                        </TooltipTrigger>
                        <TooltipContent>Compare prior period</TooltipContent>
                      </Tooltip>
                    )}

                    <Select value={selectedTag} onValueChange={setSelectedTag}>
                      <SelectTrigger
                        aria-label="Filter report by tag"
                        className="h-7 w-[108px] text-[11px]"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="__ALL__">All Tags</SelectItem>
                        {tagOptions.map((tag) => (
                          <SelectItem key={tag.id} value={tag.name}>
                            #{tag.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>

                    <Select value={selectedCurrency} onValueChange={setSelectedCurrency}>
                      <SelectTrigger
                        aria-label="Filter report by currency"
                        className="h-7 w-[94px] font-mono text-[11px]"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="__ALL__">All CCY</SelectItem>
                        {activeCurrencies.map((ccy) => (
                          <SelectItem key={ccy.code} value={ccy.code}>
                            {ccy.code}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </>
                ) : (
                  <div className="flex items-center gap-1.5">
                    <span
                      aria-hidden="true"
                      className="font-mono text-[10px] uppercase tracking-wider text-ink-muted"
                    >
                      As of
                    </span>
                    <DateInput
                      id="reports-as-of-date"
                      ariaLabel="As of Date"
                      inputSize="sm"
                      value={asOfDate}
                      onValueChange={setAsOfDate}
                      containerClassName="w-[132px]"
                    />
                  </div>
                )}
              </div>
            </div>
          </PageToolbar>

          <PageBody scroll="none" innerClassName="gap-[var(--space-section-gap)]">
            <MissingFxBanner
              currencies={missingFxCurrencies}
              onOpenCurrencies={() => setActiveRoute("currencies")}
              className="shrink-0"
            />

            {showDateRangeWarning && (
              <div
                role="alert"
                className="shrink-0 rounded-xs border border-warning-border bg-warning-subtle px-3.5 py-2 text-xs text-warning"
              >
                {usesPeriodRange
                  ? "Enter valid YYYY-MM-DD dates where From Date is on or before To Date."
                  : "Enter a valid YYYY-MM-DD As of Date."}
              </div>
            )}

            <TabsContent
              value="income"
              className="mt-0 flex min-h-0 flex-1 flex-col data-[state=inactive]:hidden"
            >
              <IncomeStatementTab
                report={incomeQuery.data}
                multiPeriodReport={multiPnlQuery.data}
                viewMode={incomeViewMode}
                isLoading={
                  incomeViewMode === "monthly" ? multiPnlQuery.isLoading : incomeQuery.isLoading
                }
                isError={incomeViewMode === "monthly" ? multiPnlQuery.isError : incomeQuery.isError}
                errorMessage={
                  incomeViewMode === "monthly"
                    ? multiPnlQuery.error instanceof Error
                      ? multiPnlQuery.error.message
                      : undefined
                    : incomeQuery.error instanceof Error
                      ? incomeQuery.error.message
                      : undefined
                }
                onRetry={() =>
                  void (incomeViewMode === "monthly"
                    ? multiPnlQuery.refetch()
                    : incomeQuery.refetch())
                }
                comparePrior={comparePrior}
                privacyMode={privacyMode}
                searchQuery={statementSearch}
                groupByParent={groupByParent}
                hideZeroBalances={hideZeroBalances}
                onDrilldownPath={handleDrilldownPath}
              />
            </TabsContent>

            <TabsContent
              value="balance"
              className="mt-0 flex min-h-0 flex-1 flex-col data-[state=inactive]:hidden"
            >
              <BalanceSheetTab
                report={balanceQuery.data}
                isLoading={balanceQuery.isLoading}
                isError={balanceQuery.isError}
                errorMessage={
                  balanceQuery.error instanceof Error ? balanceQuery.error.message : undefined
                }
                onRetry={() => void balanceQuery.refetch()}
                privacyMode={privacyMode}
                searchQuery={statementSearch}
                groupByParent={groupByParent}
                hideZeroBalances={hideZeroBalances}
                onDrilldownPath={handleDrilldownPath}
              />
            </TabsContent>

            <TabsContent
              value="cashflow"
              className="mt-0 flex min-h-0 flex-1 flex-col data-[state=inactive]:hidden"
            >
              <CashFlowTab
                report={cashFlowQuery.data}
                isLoading={cashFlowQuery.isLoading}
                isError={cashFlowQuery.isError}
                errorMessage={
                  cashFlowQuery.error instanceof Error ? cashFlowQuery.error.message : undefined
                }
                onRetry={() => void cashFlowQuery.refetch()}
                privacyMode={privacyMode}
                onDrilldownPath={handleDrilldownPath}
              />
            </TabsContent>

            <TabsContent
              value="trial"
              className="mt-0 flex min-h-0 flex-1 flex-col data-[state=inactive]:hidden"
            >
              <TrialBalanceTab
                report={trialQuery.data}
                isLoading={trialQuery.isLoading}
                isError={trialQuery.isError}
                errorMessage={
                  trialQuery.error instanceof Error ? trialQuery.error.message : undefined
                }
                onRetry={() => void trialQuery.refetch()}
                privacyMode={privacyMode}
                onDrilldownPath={handleDrilldownPath}
              />
            </TabsContent>

            <TabsContent
              value="analytics"
              className="mt-0 flex min-h-0 flex-1 flex-col data-[state=inactive]:hidden"
            >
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
    </TooltipProvider>
  );
}
