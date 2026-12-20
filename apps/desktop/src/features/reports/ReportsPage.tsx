import { Download, FileJson, Printer } from "lucide-react";
import { PageBody, PageFrame, PageHeader } from "@/components/shell";
import {
  Badge,
  Button,
  Tabs,
  TabsContent,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui";
import { MissingFxBanner } from "@/features/currencies";
import { useVaultSettings } from "@/hooks/useVaultQueries";
import { useSessionStore } from "@/stores/sessionStore";
import { useUiStore } from "@/stores/uiStore";
import { BalanceSheetTab } from "./BalanceSheetTab";
import { CashFlowTab } from "./CashFlowTab";
import { IncomeStatementTab } from "./IncomeStatementTab";
import { ReportToolbar } from "./ReportToolbar";
import { TrialBalanceTab } from "./TrialBalanceTab";
import { useReportDrilldown } from "./useReportDrilldown";
import { useReportExport } from "./useReportExport";
import { type ReportTabId, useReportFilters } from "./useReportFilters";
import { useReportQueries } from "./useReportQueries";
import { VisualAnalyticsTab } from "./VisualAnalyticsTab";

export function ReportsPage() {
  const session = useSessionStore((state) => state.session);
  const privacyMode = useUiStore((state) => state.privacyMode);
  const setActiveRoute = useUiStore((state) => state.setActiveRoute);

  const settingsQuery = useVaultSettings();
  const fiscalYearStartMonth = settingsQuery.data?.fiscalYearStartMonth ?? 1;

  const { filters, actions, derived } = useReportFilters(fiscalYearStartMonth);
  const queries = useReportQueries({ ...filters, ...derived });
  const handleExport = useReportExport(queries.activeExportPayload);
  const handleDrilldownPath = useReportDrilldown({
    accountsByPath: queries.accountsByPath,
    usesPeriodRange: derived.usesPeriodRange,
    validRange: derived.validRange,
    validAsOf: derived.validAsOf,
    dateFrom: filters.dateFrom,
    dateTo: filters.dateTo,
    asOfDate: filters.asOfDate,
  });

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
              disabled={!queries.activeExportPayload}
              leftIcon={<Download className="h-3.5 w-3.5" />}
              onClick={() => void handleExport("csv")}
            >
              Export CSV
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="xs"
              disabled={!queries.activeExportPayload}
              leftIcon={<FileJson className="h-3.5 w-3.5" />}
              onClick={() => void handleExport("json")}
            >
              Export JSON
            </Button>
          </div>
        </PageHeader>

        <Tabs
          value={filters.activeTab}
          onValueChange={(value) => actions.setActiveTab(value as ReportTabId)}
          className="flex min-h-0 flex-1 flex-col overflow-hidden"
        >
          <ReportToolbar
            filters={filters}
            actions={actions}
            supportsStatementControls={derived.supportsStatementControls}
            usesPeriodRange={derived.usesPeriodRange}
            tags={queries.tagsQuery.data ?? []}
            currencies={queries.currenciesQuery.data ?? []}
          />

          <PageBody scroll="none" innerClassName="gap-[var(--space-section-gap)]">
            <MissingFxBanner
              currencies={queries.missingFxCurrencies}
              onOpenCurrencies={() => setActiveRoute("currencies")}
              className="shrink-0"
            />

            {derived.showDateRangeWarning && (
              <div
                role="alert"
                className="shrink-0 rounded-xs border border-warning-border bg-warning-subtle px-3.5 py-2 text-xs text-warning"
              >
                {derived.usesPeriodRange
                  ? "Enter valid YYYY-MM-DD dates where From Date is on or before To Date."
                  : "Enter a valid YYYY-MM-DD As of Date."}
              </div>
            )}

            <TabsContent
              value="income"
              className="mt-0 flex min-h-0 flex-1 flex-col data-[state=inactive]:hidden"
            >
              <IncomeStatementTab
                report={queries.incomeQuery.data}
                multiPeriodReport={queries.multiPnlQuery.data}
                viewMode={filters.incomeViewMode}
                isLoading={
                  filters.incomeViewMode === "monthly"
                    ? queries.multiPnlQuery.isLoading
                    : queries.incomeQuery.isLoading
                }
                isError={
                  filters.incomeViewMode === "monthly"
                    ? queries.multiPnlQuery.isError
                    : queries.incomeQuery.isError
                }
                errorMessage={
                  filters.incomeViewMode === "monthly"
                    ? queries.multiPnlQuery.error instanceof Error
                      ? queries.multiPnlQuery.error.message
                      : undefined
                    : queries.incomeQuery.error instanceof Error
                      ? queries.incomeQuery.error.message
                      : undefined
                }
                onRetry={() =>
                  void (filters.incomeViewMode === "monthly"
                    ? queries.multiPnlQuery.refetch()
                    : queries.incomeQuery.refetch())
                }
                comparePrior={filters.comparePrior}
                privacyMode={privacyMode}
                searchQuery={filters.statementSearch}
                groupByParent={filters.groupByParent}
                hideZeroBalances={filters.hideZeroBalances}
                onDrilldownPath={handleDrilldownPath}
              />
            </TabsContent>

            <TabsContent
              value="balance"
              className="mt-0 flex min-h-0 flex-1 flex-col data-[state=inactive]:hidden"
            >
              <BalanceSheetTab
                report={queries.balanceQuery.data}
                isLoading={queries.balanceQuery.isLoading}
                isError={queries.balanceQuery.isError}
                errorMessage={
                  queries.balanceQuery.error instanceof Error
                    ? queries.balanceQuery.error.message
                    : undefined
                }
                onRetry={() => void queries.balanceQuery.refetch()}
                privacyMode={privacyMode}
                searchQuery={filters.statementSearch}
                groupByParent={filters.groupByParent}
                hideZeroBalances={filters.hideZeroBalances}
                onDrilldownPath={handleDrilldownPath}
              />
            </TabsContent>

            <TabsContent
              value="cashflow"
              className="mt-0 flex min-h-0 flex-1 flex-col data-[state=inactive]:hidden"
            >
              <CashFlowTab
                report={queries.cashFlowQuery.data}
                isLoading={queries.cashFlowQuery.isLoading}
                isError={queries.cashFlowQuery.isError}
                errorMessage={
                  queries.cashFlowQuery.error instanceof Error
                    ? queries.cashFlowQuery.error.message
                    : undefined
                }
                onRetry={() => void queries.cashFlowQuery.refetch()}
                privacyMode={privacyMode}
                onDrilldownPath={handleDrilldownPath}
              />
            </TabsContent>

            <TabsContent
              value="trial"
              className="mt-0 flex min-h-0 flex-1 flex-col data-[state=inactive]:hidden"
            >
              <TrialBalanceTab
                report={queries.trialQuery.data}
                isLoading={queries.trialQuery.isLoading}
                isError={queries.trialQuery.isError}
                errorMessage={
                  queries.trialQuery.error instanceof Error
                    ? queries.trialQuery.error.message
                    : undefined
                }
                onRetry={() => void queries.trialQuery.refetch()}
                privacyMode={privacyMode}
                onDrilldownPath={handleDrilldownPath}
              />
            </TabsContent>

            <TabsContent
              value="analytics"
              className="mt-0 flex min-h-0 flex-1 flex-col data-[state=inactive]:hidden"
            >
              <VisualAnalyticsTab
                report={queries.analyticsQuery.data}
                isLoading={queries.analyticsQuery.isLoading}
                isError={queries.analyticsQuery.isError}
                errorMessage={
                  queries.analyticsQuery.error instanceof Error
                    ? queries.analyticsQuery.error.message
                    : undefined
                }
                onRetry={() => void queries.analyticsQuery.refetch()}
                dateFrom={filters.dateFrom}
                dateTo={filters.dateTo}
                privacyMode={privacyMode}
              />
            </TabsContent>
          </PageBody>
        </Tabs>
      </PageFrame>
    </TooltipProvider>
  );
}
