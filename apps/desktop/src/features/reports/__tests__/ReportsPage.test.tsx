import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  balanceSheetQueryKey,
  buildReportExportFilename,
  cashFlowStatementQueryKey,
  formatMinorPlainDecimal,
  incomeStatementQueryKey,
  REPORTS_QUERY_KEY,
  ReportsPage,
  serializeReportToCsv,
  serializeReportToJson,
  trialBalanceQueryKey,
  visualAnalyticsQueryKey,
} from "@/features/reports";
import {
  type BalanceSheetReport_Serialize,
  type CashFlowStatementReport_Serialize,
  commands,
  type IncomeStatementReport_Serialize,
  type TrialBalanceReport,
  type VaultSettings_Serialize,
  type VisualAnalyticsReport_Serialize,
} from "@/lib/bindings";
import { getFiscalYearStartIsoDate, getMonthStartIsoDate, getTodayIsoDate } from "@/lib/dates";
import { queryClient } from "@/lib/queryClient";
import { useSessionStore } from "@/stores/sessionStore";
import { useUiStore } from "@/stores/uiStore";

const SAMPLE_INCOME: IncomeStatementReport_Serialize = {
  baseCurrency: "USD",
  baseSymbol: "$",
  baseExponent: 2,
  dateFrom: "2026-01-01",
  dateTo: "2026-03-31",
  priorDateFrom: null,
  priorDateTo: null,
  incomeLines: [
    {
      accountId: "acc-salary",
      path: "Income:Salary",
      groupPrefix: "Income:Salary",
      nativeCurrency: "USD",
      nativeSymbol: "$",
      nativeExponent: 2,
      nativeMinor: 9_000_00,
      baseMinor: 9_000_00,
      priorBaseMinor: null,
      deltaPct: null,
    },
  ],
  expenseLines: [
    {
      accountId: "acc-cloud",
      path: "Expenses:Business:Cloud",
      groupPrefix: "Expenses:Business",
      nativeCurrency: "EUR",
      nativeSymbol: "€",
      nativeExponent: 2,
      nativeMinor: 1_800_00,
      baseMinor: 2_000_00,
      priorBaseMinor: null,
      deltaPct: null,
    },
  ],
  totalIncomeMinor: 9_000_00,
  totalExpenseMinor: 2_000_00,
  netIncomeMinor: 7_000_00,
  priorNetIncomeMinor: null,
  netIncomeDeltaPct: null,
  missingFxCurrencies: [],
};

const SAMPLE_BALANCE_SHEET: BalanceSheetReport_Serialize = {
  baseCurrency: "USD",
  baseSymbol: "$",
  baseExponent: 2,
  asOfDate: "2026-03-31",
  fiscalYearStart: "2026-01-01",
  assetLines: [
    {
      accountId: "acc-bank",
      path: "Assets:Bank:Mercury",
      groupPrefix: "Assets:Bank",
      nativeCurrency: "USD",
      nativeSymbol: "$",
      nativeExponent: 2,
      nativeMinor: 15_000_00,
      baseMinor: 15_000_00,
      priorBaseMinor: null,
      deltaPct: null,
    },
  ],
  liabilityLines: [
    {
      accountId: "acc-card",
      path: "Liabilities:Card:Visa",
      groupPrefix: "Liabilities:Card",
      nativeCurrency: "USD",
      nativeSymbol: "$",
      nativeExponent: 2,
      nativeMinor: 2_000_00,
      baseMinor: 2_000_00,
      priorBaseMinor: null,
      deltaPct: null,
    },
  ],
  equityLines: [
    {
      accountId: "acc-eq",
      path: "Equity:Opening-Balances",
      groupPrefix: "Equity:Opening-Balances",
      nativeCurrency: "USD",
      nativeSymbol: "$",
      nativeExponent: 2,
      nativeMinor: 5_000_00,
      baseMinor: 5_000_00,
      priorBaseMinor: null,
      deltaPct: null,
    },
  ],
  totalAssetsMinor: 15_000_00,
  totalLiabilitiesMinor: 2_000_00,
  totalEquityMinor: 5_000_00,
  retainedEarningsMinor: 1_000_00,
  currentPeriodNetIncomeMinor: 7_000_00,
  translationAdjustmentMinor: 0,
  totalLiabilitiesAndEquityMinor: 15_000_00,
  equationBalanced: true,
  missingFxCurrencies: [],
};

const SAMPLE_CASH_FLOW: CashFlowStatementReport_Serialize = {
  baseCurrency: "USD",
  baseSymbol: "$",
  baseExponent: 2,
  dateFrom: "2026-01-01",
  dateTo: "2026-03-31",
  cashAccountLines: [
    {
      accountId: "acc-bank",
      path: "Assets:Bank:Mercury",
      groupPrefix: "Assets:Bank",
      nativeCurrency: "USD",
      nativeSymbol: "$",
      nativeExponent: 2,
      nativeMinor: 7_000_00,
      baseMinor: 7_000_00,
      priorBaseMinor: null,
      deltaPct: null,
    },
  ],
  inflowCategories: [{ pathPrefix: "Income:Salary", amountMinor: 9_000_00, sharePct: "100.0" }],
  outflowCategories: [
    { pathPrefix: "Expenses:Business", amountMinor: 2_000_00, sharePct: "100.0" },
  ],
  totalInflowMinor: 9_000_00,
  totalOutflowMinor: 2_000_00,
  netCashChangeMinor: 7_000_00,
  beginningCashMinor: 8_000_00,
  endingCashMinor: 15_000_00,
  operatingNetMinor: 7_000_00,
  investingNetMinor: 0,
  financingNetMinor: 0,
  fxEffectMinor: 0,
  missingFxCurrencies: [],
};

const SAMPLE_TRIAL_BALANCE: TrialBalanceReport = {
  asOfDate: "2026-03-31",
  rows: [
    {
      accountId: "acc-bank",
      path: "Assets:Bank:Mercury",
      accountType: "Asset",
      isSystem: false,
      currencyCode: "USD",
      symbol: "$",
      exponent: 2,
      debitMinor: 15_000_00,
      creditMinor: 0,
      endingBalanceMinor: 15_000_00,
    },
    {
      accountId: "acc-fx-usd",
      path: "Trading:FX:USD",
      accountType: "Trading",
      isSystem: true,
      currencyCode: "USD",
      symbol: "$",
      exponent: 2,
      debitMinor: 0,
      creditMinor: 15_000_00,
      endingBalanceMinor: -15_000_00,
    },
  ],
  totals: [
    {
      currencyCode: "USD",
      symbol: "$",
      exponent: 2,
      totalDebitMinor: 15_000_00,
      totalCreditMinor: 15_000_00,
      balanced: true,
    },
  ],
  allBalanced: true,
};

const SAMPLE_ANALYTICS: VisualAnalyticsReport_Serialize = {
  baseCurrency: "USD",
  baseSymbol: "$",
  baseExponent: 2,
  dateFrom: "2026-01-01",
  dateTo: "2026-03-31",
  expenseBreakdown: [
    { pathPrefix: "Expenses:Business", amountMinor: 1_500_00, sharePct: "75.0" },
    { pathPrefix: "Expenses:Living", amountMinor: 500_00, sharePct: "25.0" },
  ],
  dailySpending: [
    { date: "2026-03-01", outflowMinor: 1_500_00 },
    { date: "2026-03-15", outflowMinor: 500_00 },
  ],
  currencyExposure: [
    {
      currencyCode: "USD",
      symbol: "$",
      exponent: 2,
      assetsMinor: 15_000_00,
      liabilitiesMinor: 2_000_00,
      netNativeMinor: 13_000_00,
      tradingPositionMinor: 0,
      baseEquivalentMinor: 13_000_00,
      latestRateDecimal: "1",
    },
  ],
  avgMonthlyBurnMinor: 1_000_00,
  liquidAssetsMinor: 15_000_00,
  runwayMonths: "15.0",
  missingFxCurrencies: ["JPY"],
};

const DEFAULT_SETTINGS: VaultSettings_Serialize = {
  baseCurrency: "USD",
  fiscalYearStartMonth: 1,
  accountingPolicy: "FlexiblePersonal",
  dateFormat: "YYYY-MM-DD",
  defaultEntryMode: "Quick",
  timeoutSeconds: 900,
  lockOnMinimize: false,
  lockOnSuspend: true,
  density: "Compact",
  animationLevel: "Reduced",
  privacyModeDefault: false,
  lockBeforeDate: null,
};

function renderReportsPage() {
  return render(
    <QueryClientProvider client={queryClient}>
      <ReportsPage />
    </QueryClientProvider>,
  );
}

describe("ReportsPage Financial Statements & Visual Analytics", () => {
  const originalHasPointerCapture = Element.prototype.hasPointerCapture;
  const originalReleasePointerCapture = Element.prototype.releasePointerCapture;
  const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;

  beforeEach(() => {
    queryClient.clear();
    Element.prototype.hasPointerCapture = () => false;
    Element.prototype.releasePointerCapture = () => {};
    HTMLElement.prototype.scrollIntoView = () => {};

    useSessionStore.setState({
      status: "unlocked",
      session: {
        vaultId: "vault-1",
        vaultName: "Studio Books",
        filePath: "/tmp/studio.finnca",
        baseCurrency: "USD",
        timeoutSeconds: 900,
        accountCount: 6,
        settings: DEFAULT_SETTINGS,
      },
      vaults: [],
      activeVaultId: "vault-1",
      warningSeconds: null,
      lockReason: null,
    });

    useUiStore.setState({
      activeRoute: "reports",
      sidebarCollapsed: false,
      privacyMode: false,
      commandPaletteOpen: false,
      vaultManagerOpen: false,
      entryComposerOpen: false,
      entryComposerMode: null,
      entryComposerEditing: null,
      entryComposerDuplicateSource: null,
      entryComposerNonce: 0,
      createAccountRequestNonce: 0,
      pendingCreateAccount: false,
      ledgerAccountPrefixFilter: null,
      toasts: [],
    });

    vi.spyOn(commands, "getSettings").mockResolvedValue({
      status: "ok",
      data: DEFAULT_SETTINGS,
    });
    vi.spyOn(commands, "listAccounts").mockResolvedValue({ status: "ok", data: [] });
    vi.spyOn(commands, "listTags").mockResolvedValue({ status: "ok", data: [] });
    vi.spyOn(commands, "listCurrencies").mockResolvedValue({
      status: "ok",
      data: [{ code: "USD", name: "US Dollar", symbol: "$", exponent: 2, isCustom: false }],
    });
    vi.spyOn(commands, "getIncomeStatementFiltered").mockImplementation(
      async (_from, _to, comparePrior) => ({
        status: "ok",
        data: comparePrior
          ? {
              ...SAMPLE_INCOME,
              priorDateFrom: "2025-10-01",
              priorDateTo: "2025-12-31",
              priorNetIncomeMinor: 5_000_00,
              netIncomeDeltaPct: "+40.0",
              incomeLines: SAMPLE_INCOME.incomeLines.map((line) => ({
                ...line,
                priorBaseMinor: 7_000_00,
                deltaPct: "+28.6",
              })),
            }
          : SAMPLE_INCOME,
      }),
    );
    vi.spyOn(commands, "getBalanceSheet").mockResolvedValue({
      status: "ok",
      data: SAMPLE_BALANCE_SHEET,
    });
    vi.spyOn(commands, "getCashFlowStatementFiltered").mockResolvedValue({
      status: "ok",
      data: SAMPLE_CASH_FLOW,
    });
    vi.spyOn(commands, "getTrialBalance").mockResolvedValue({
      status: "ok",
      data: SAMPLE_TRIAL_BALANCE,
    });
    vi.spyOn(commands, "getVisualAnalyticsFiltered").mockResolvedValue({
      status: "ok",
      data: SAMPLE_ANALYTICS,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    queryClient.clear();
    Element.prototype.hasPointerCapture = originalHasPointerCapture;
    Element.prototype.releasePointerCapture = originalReleasePointerCapture;
    HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
  });

  it("uses_vault_scoped_query_keys_under_reports_prefix", () => {
    expect(REPORTS_QUERY_KEY[0]).toBe("reports");
    expect(incomeStatementQueryKey("vault-1", "2026-01-01", "2026-03-31", false)).not.toEqual(
      incomeStatementQueryKey("vault-2", "2026-01-01", "2026-03-31", false),
    );
    expect(balanceSheetQueryKey("vault-1", "2026-03-31")[0]).toBe("reports");
    expect(cashFlowStatementQueryKey("vault-1", "2026-01-01", "2026-03-31")[0]).toBe("reports");
    expect(trialBalanceQueryKey("vault-1", "2026-03-31")[0]).toBe("reports");
    expect(visualAnalyticsQueryKey("vault-1", "2026-01-01", "2026-03-31")[0]).toBe("reports");
  });

  it("renders_income_statement_and_toggles_prior_period_comparison", async () => {
    const user = userEvent.setup();
    renderReportsPage();

    expect((await screen.findAllByText("$9,000.00")).length).toBeGreaterThan(0);
    expect(screen.getAllByText("$2,000.00").length).toBeGreaterThan(0);
    expect(screen.getByText("+$7,000.00")).toBeInTheDocument();
    expect(screen.getByText("77.8%")).toBeInTheDocument();
    expect(screen.getByText("€1,800.00")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Compare Prior Period/i }));

    await waitFor(() => {
      expect(commands.getIncomeStatementFiltered).toHaveBeenCalledWith(
        expect.any(String),
        expect.any(String),
        true,
        null,
        null,
      );
      expect(screen.getByText("+40.0%")).toBeInTheDocument();
      expect(screen.getByText("+28.6%")).toBeInTheDocument();
    });

    act(() => {
      useUiStore.getState().setPrivacyMode(true);
    });
    await waitFor(() => {
      expect(screen.queryByText("$9,000.00")).not.toBeInTheDocument();
      expect(screen.queryByText("+40.0%")).not.toBeInTheDocument();
    });
  });

  it("switches_across_balance_sheet_cash_flow_trial_balance_and_visual_analytics", async () => {
    const user = userEvent.setup();
    renderReportsPage();

    await screen.findAllByText("$9,000.00");

    await user.click(screen.getByRole("tab", { name: "Balance Sheet" }));
    expect(await screen.findByText("A = L + E ✓ Balanced")).toBeInTheDocument();
    expect(screen.getByText("Virtual Retained Earnings (Prior Fiscal Years)")).toBeInTheDocument();
    expect(screen.getByText("+$1,000.00")).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "Cash Flow" }));
    expect(await screen.findByText("Cash & Asset Accounts Net Movement")).toBeInTheDocument();
    expect(screen.getByText("Inflow Category Breakdown")).toBeInTheDocument();
    expect(screen.getByText("Outflow Category Breakdown")).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "Trial Balance" }));
    expect(await screen.findByText("All Currencies Balanced ✓")).toBeInTheDocument();
    expect(screen.getByText("SYSTEM")).toBeInTheDocument();
    expect(screen.getByLabelText("Trading:FX:USD")).toBeInTheDocument();

    await user.type(screen.getByPlaceholderText("Filter account path or currency..."), "Mercury");
    await waitFor(() => {
      expect(screen.getByLabelText("Assets:Bank:Mercury")).toBeInTheDocument();
      expect(screen.queryByTitle("Trading:FX:USD")).not.toBeInTheDocument();
    });

    await user.click(screen.getByRole("tab", { name: "Visual Analytics" }));
    expect(await screen.findByText("$1,000.00")).toBeInTheDocument();
    expect(screen.getByText("15.0 mo")).toBeInTheDocument();
    expect(screen.getByTestId("analytics-expense-chart")).toHaveAttribute(
      "data-chart-fallback",
      "true",
    );
    expect(screen.getByTestId("analytics-heatmap-chart")).toHaveAttribute(
      "data-chart-fallback",
      "true",
    );
    expect(screen.getByTestId("analytics-exposure-chart")).toHaveAttribute(
      "data-chart-fallback",
      "true",
    );

    await user.click(screen.getByRole("button", { name: "Treemap" }));

    const fxBanner = screen.getByRole("status", { name: "Missing FX rates warning" });
    expect(within(fxBanner).getByText("JPY")).toBeInTheDocument();
  });

  it("serializes_and_exports_csv_and_json_cleanly", async () => {
    const user = userEvent.setup();
    const createObjectUrlSpy = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:finnca-test");
    const revokeObjectUrlSpy = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const anchorClickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {});

    expect(formatMinorPlainDecimal(125_050, 2)).toBe("1250.50");
    expect(formatMinorPlainDecimal(-500, 0)).toBe("-500");

    const csv = serializeReportToCsv({ kind: "income", data: SAMPLE_INCOME });
    expect(csv).toContain("Section,Account Path,Group");
    expect(csv).toContain("Income,Income:Salary,Income:Salary,USD,9000.00,USD,9000.00");
    expect(csv).toContain("Summary,Net Income,,,");

    const bsCsv = serializeReportToCsv({ kind: "balance", data: SAMPLE_BALANCE_SHEET });
    expect(bsCsv).toContain("Virtual Retained Earnings (Prior Periods)");
    expect(bsCsv).toContain("Total Liabilities & Equity");

    const tbCsv = serializeReportToCsv({ kind: "trial", data: SAMPLE_TRIAL_BALANCE });
    expect(tbCsv).toContain("TOTAL (USD),,,USD,15000.00,15000.00,BALANCED");

    const json = serializeReportToJson({ kind: "income", data: SAMPLE_INCOME });
    expect(JSON.parse(json).netIncomeMinor).toBe(700000);
    expect(buildReportExportFilename({ kind: "balance", data: SAMPLE_BALANCE_SHEET }, "csv")).toBe(
      "finnca-balance-sheet-2026-03-31.csv",
    );

    renderReportsPage();
    await screen.findAllByText("$9,000.00");

    await user.click(screen.getByRole("button", { name: /Export CSV/i }));
    expect(createObjectUrlSpy).toHaveBeenCalledTimes(1);
    expect(anchorClickSpy).toHaveBeenCalledTimes(1);
    expect(revokeObjectUrlSpy).toHaveBeenCalledTimes(1);
    expect(useUiStore.getState().toasts[0]?.title).toBe("Exported CSV");

    await user.click(screen.getByRole("button", { name: /Export JSON/i }));
    expect(createObjectUrlSpy).toHaveBeenCalledTimes(2);
    expect(useUiStore.getState().toasts[1]?.title).toBe("Exported JSON");
  });

  it("displays_balance_sheet_imbalance_badge_and_masks_visual_analytics_in_privacy_mode", async () => {
    const user = userEvent.setup();
    vi.spyOn(commands, "getBalanceSheet").mockResolvedValue({
      status: "ok",
      data: {
        ...SAMPLE_BALANCE_SHEET,
        totalLiabilitiesAndEquityMinor: 14_000_00,
        equationBalanced: false,
      },
    });

    renderReportsPage();
    await screen.findAllByText("$9,000.00");

    await user.click(screen.getByRole("tab", { name: "Balance Sheet" }));
    expect(await screen.findByText("A ≠ L + E · Imbalance")).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "Visual Analytics" }));
    expect(await screen.findByText("15.0 mo")).toBeInTheDocument();

    act(() => {
      useUiStore.getState().setPrivacyMode(true);
    });
    await waitFor(() => {
      expect(screen.queryByText("15.0 mo")).not.toBeInTheDocument();
      expect(screen.queryByText("$1,000.00")).not.toBeInTheDocument();
    });
  });

  it("uses_vault_fiscal_year_start_month_for_initial_date_from_and_ytd_preset", async () => {
    const user = userEvent.setup();
    vi.spyOn(commands, "getSettings").mockResolvedValue({
      status: "ok",
      data: {
        ...DEFAULT_SETTINGS,
        fiscalYearStartMonth: 7,
      },
    });

    const today = getTodayIsoDate();
    const expectedFyStart = getFiscalYearStartIsoDate(today, 7);
    const expectedMonthStart = getMonthStartIsoDate(today);

    renderReportsPage();

    await waitFor(() => {
      expect(screen.getByLabelText("From Date")).toHaveValue(expectedFyStart);
      expect(commands.getIncomeStatementFiltered).toHaveBeenLastCalledWith(
        expectedFyStart,
        today,
        false,
        null,
        null,
      );
    });

    await user.click(screen.getByRole("button", { name: "MTD" }));
    expect(screen.getByLabelText("From Date")).toHaveValue(expectedMonthStart);

    await user.click(screen.getByRole("button", { name: "YTD" }));
    expect(screen.getByLabelText("From Date")).toHaveValue(expectedFyStart);
  });

  it("switches_to_monthly_pnl_matrix_applies_tag_and_currency_filters_and_exports_via_ipc", async () => {
    const user = userEvent.setup();
    vi.spyOn(commands, "listTags").mockResolvedValue({
      status: "ok",
      data: [{ id: "tag-infra", name: "infra", colorToken: "accent" }],
    });
    const multiSpy = vi.spyOn(commands, "getMultiPeriodIncomeStatement").mockResolvedValue({
      status: "ok",
      data: {
        baseCurrency: "USD",
        baseSymbol: "$",
        baseExponent: 2,
        dateFrom: "2026-01-01",
        dateTo: "2026-03-31",
        months: ["2026-01", "2026-02", "2026-03"],
        incomeRows: [
          {
            accountId: "acc-sal",
            groupPrefix: "Income:Salary",
            path: "Income:Salary",
            monthlyMinors: [300_000, 300_000, 300_000],
            totalMinor: 900_000,
          },
        ],
        expenseRows: [],
        monthlyIncomeTotals: [300_000, 300_000, 300_000],
        monthlyExpenseTotals: [0, 0, 0],
        monthlyNetTotals: [300_000, 300_000, 300_000],
        missingFxCurrencies: [],
      },
    });
    const pickSaveSpy = vi.spyOn(commands, "pickSaveFile").mockResolvedValue({
      status: "ok",
      data: "/tmp/monthly-pnl.csv",
    });
    const exportReportSpy = vi.spyOn(commands, "exportReportFile").mockResolvedValue({
      status: "ok",
      data: "/tmp/monthly-pnl.csv",
    });

    renderReportsPage();

    await screen.findByText("+$7,000.00");
    await user.click(screen.getByRole("button", { name: "Monthly Matrix" }));
    expect(
      await screen.findByText("Monthly Income & Expense Comparison Matrix"),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("combobox", { name: "Filter report by tag" }));
    await user.click(screen.getByRole("option", { name: "#infra" }));

    await waitFor(() => {
      expect(multiSpy).toHaveBeenLastCalledWith(
        expect.any(String),
        expect.any(String),
        "infra",
        null,
      );
    });

    await user.click(screen.getByRole("button", { name: "Export CSV" }));
    await waitFor(() => {
      expect(pickSaveSpy).toHaveBeenCalled();
      expect(exportReportSpy).toHaveBeenCalledWith(
        "/tmp/monthly-pnl.csv",
        "csv",
        expect.stringContaining("2026-01"),
      );
    });

    await user.click(screen.getByRole("tab", { name: "Cash Flow" }));
    expect(await screen.findByText("Operating Net")).toBeInTheDocument();
    expect(screen.getByText("Beginning Cash")).toBeInTheDocument();
    expect(screen.getByText("Ending Cash")).toBeInTheDocument();
  });

  it("renders_monthly_matrix_income_expense_totals_and_guards_negative_asset_debt_ratio", async () => {
    const user = userEvent.setup();
    vi.spyOn(commands, "getMultiPeriodIncomeStatement").mockResolvedValue({
      status: "ok",
      data: {
        dateFrom: "2026-01-01",
        dateTo: "2026-02-28",
        baseCurrency: "USD",
        baseSymbol: "$",
        baseExponent: 2,
        months: ["2026-01", "2026-02"],
        incomeRows: [
          {
            accountId: "inc-1",
            groupPrefix: "Income:Salary",
            path: "Income:Salary",
            monthlyMinors: [400_000, 450_000],
            totalMinor: 850_000,
          },
        ],
        expenseRows: [
          {
            accountId: "exp-1",
            groupPrefix: "Expenses:Rent",
            path: "Expenses:Rent",
            monthlyMinors: [150_000, 150_000],
            totalMinor: 300_000,
          },
        ],
        monthlyIncomeTotals: [400_000, 450_000],
        monthlyExpenseTotals: [150_000, 150_000],
        monthlyNetTotals: [250_000, 300_000],
        missingFxCurrencies: [],
      },
    });
    vi.spyOn(commands, "getBalanceSheet").mockResolvedValue({
      status: "ok",
      data: {
        ...SAMPLE_BALANCE_SHEET,
        totalAssetsMinor: -50_000,
        totalLiabilitiesMinor: 25_000,
        totalLiabilitiesAndEquityMinor: -50_000,
      },
    });

    renderReportsPage();
    await screen.findByText("+$7,000.00");

    await user.click(screen.getByRole("button", { name: "Monthly Matrix" }));
    const matrixTable = await screen.findByRole("table");
    const footer = matrixTable.querySelector("tfoot");
    expect(footer).not.toBeNull();
    expect(within(footer as HTMLElement).getByText("Total Income")).toBeInTheDocument();
    expect(within(footer as HTMLElement).getByText("Total Expenses")).toBeInTheDocument();
    expect(within(footer as HTMLElement).getByText("Net Income")).toBeInTheDocument();
    expect(within(footer as HTMLElement).getByText("$8,500.00")).toBeInTheDocument();
    expect(within(footer as HTMLElement).getByText("$3,000.00")).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "Balance Sheet" }));
    expect((await screen.findAllByText("-$500.00")).length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText(/Debt-to-Asset/i)).not.toBeInTheDocument();
  });

  it("avoids_rendering_undefined_expense_ratio_when_income_is_zero_or_negative", async () => {
    vi.spyOn(commands, "getIncomeStatementFiltered").mockResolvedValue({
      status: "ok",
      data: {
        ...SAMPLE_INCOME,
        incomeLines: [],
        totalIncomeMinor: 0,
        totalExpenseMinor: 200_000,
        netIncomeMinor: -200_000,
      },
    });

    renderReportsPage();
    expect(await screen.findByText("-$2,000.00")).toBeInTheDocument();
    expect(screen.queryByText(/undefined/i)).not.toBeInTheDocument();
    expect(screen.getByText("1 categories")).toBeInTheDocument();
  });
});
