import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cashflowSeriesQueryKey,
  netWorthSeriesQueryKey,
  OverviewPage,
  overviewMetricsQueryKey,
} from "@/features/overview";
import {
  type CashflowSeries,
  commands,
  type NetWorthSeries,
  type OverviewMetrics_Serialize,
  type VaultSettings_Serialize,
} from "@/lib/bindings";
import { queryClient } from "@/lib/queryClient";
import { useSessionStore } from "@/stores/sessionStore";
import { useUiStore } from "@/stores/uiStore";

const TEST_SETTINGS: VaultSettings_Serialize = {
  baseCurrency: "USD",
  fiscalYearStartMonth: 1,
  dateFormat: "YYYY-MM-DD",
  timeoutSeconds: 900,
  lockOnMinimize: false,
  lockOnSuspend: false,
  accountingPolicy: "FlexiblePersonal",
  lockBeforeDate: null,
  defaultEntryMode: "Quick",
  density: "Compact",
  animationLevel: "Full",
  privacyModeDefault: false,
};

const echartsMocks = vi.hoisted(() => {
  const setOption = vi.fn();
  const resize = vi.fn();
  const dispose = vi.fn();
  const init = vi.fn(() => ({
    setOption,
    resize,
    dispose,
  }));
  return { setOption, resize, dispose, init };
});

vi.mock("echarts/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("echarts/core")>();
  return {
    ...actual,
    init: echartsMocks.init,
  };
});

const SAMPLE_METRICS: OverviewMetrics_Serialize = {
  baseCurrency: "USD",
  baseSymbol: "$",
  baseExponent: 2,
  asOfDate: "2026-03-31",
  netWorthMinor: 12_500_00,
  totalAssetsMinor: 14_000_00,
  totalLiabilitiesMinor: 1_500_00,
  periodInflowMinor: 5_000_00,
  periodOutflowMinor: 2_000_00,
  netCashflowMinor: 3_000_00,
  savingsRatePct: "60.0",
  netWorthDeltaPct: "+27.3",
  inflowDeltaPct: "+25.0",
  outflowDeltaPct: "-10.0",
  topExpensePaths: [
    { pathPrefix: "Expenses:Business", amountMinor: 1_500_00, sharePct: "75.0" },
    { pathPrefix: "Expenses:Living", amountMinor: 500_00, sharePct: "25.0" },
  ],
  liquidityAccounts: [
    {
      accountId: "acc-checking",
      path: "Assets:Bank:Mercury",
      accountType: "Asset",
      nativeCurrency: "USD",
      nativeSymbol: "$",
      nativeExponent: 2,
      nativeMinor: 10_000_00,
      baseEquivalentMinor: 10_000_00,
    },
    {
      accountId: "acc-eur",
      path: "Assets:Bank:Wise:EUR",
      accountType: "Asset",
      nativeCurrency: "EUR",
      nativeSymbol: "€",
      nativeExponent: 2,
      nativeMinor: 3_600_00,
      baseEquivalentMinor: 4_000_00,
    },
    {
      accountId: "acc-visa",
      path: "Liabilities:Card:Visa",
      accountType: "Liability",
      nativeCurrency: "USD",
      nativeSymbol: "$",
      nativeExponent: 2,
      nativeMinor: -1_500_00,
      baseEquivalentMinor: -1_500_00,
    },
  ],
  missingFxCurrencies: [],
};

const SAMPLE_NET_WORTH: NetWorthSeries = {
  baseCurrency: "USD",
  baseSymbol: "$",
  baseExponent: 2,
  points: [
    {
      date: "2026-01-31",
      netWorthMinor: 8_000_00,
      assetsMinor: 9_500_00,
      liabilitiesMinor: 1_500_00,
    },
    {
      date: "2026-02-28",
      netWorthMinor: 9_820_00,
      assetsMinor: 11_320_00,
      liabilitiesMinor: 1_500_00,
    },
    {
      date: "2026-03-31",
      netWorthMinor: 12_500_00,
      assetsMinor: 14_000_00,
      liabilitiesMinor: 1_500_00,
    },
  ],
  missingFxCurrencies: [],
};

const SAMPLE_CASHFLOW: CashflowSeries = {
  baseCurrency: "USD",
  baseSymbol: "$",
  baseExponent: 2,
  points: [
    { period: "2026-01", inflowMinor: 4_000_00, outflowMinor: 2_400_00, netMinor: 1_600_00 },
    { period: "2026-02", inflowMinor: 4_000_00, outflowMinor: 2_220_00, netMinor: 1_780_00 },
    { period: "2026-03", inflowMinor: 5_000_00, outflowMinor: 2_000_00, netMinor: 3_000_00 },
  ],
  missingFxCurrencies: [],
};

function renderOverviewPage() {
  return render(
    <QueryClientProvider client={queryClient}>
      <OverviewPage />
    </QueryClientProvider>,
  );
}

describe("OverviewPage Executive Financial Cockpit", () => {
  beforeEach(() => {
    queryClient.clear();

    useSessionStore.setState({
      status: "unlocked",
      session: {
        vaultId: "vault-1",
        vaultName: "Studio Books",
        filePath: "/tmp/studio.finnca",
        baseCurrency: "USD",
        timeoutSeconds: 900,
        accountCount: 5,
        settings: TEST_SETTINGS,
      },
      vaults: [],
      activeVaultId: "vault-1",
      warningSeconds: null,
      lockReason: null,
    });

    useUiStore.setState({
      activeRoute: "overview",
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

    vi.spyOn(commands, "getOverviewMetricsForRange").mockResolvedValue({
      status: "ok",
      data: SAMPLE_METRICS,
    });
    vi.spyOn(commands, "getNetWorthSeries").mockResolvedValue({
      status: "ok",
      data: SAMPLE_NET_WORTH,
    });
    vi.spyOn(commands, "getCashflowSeries").mockResolvedValue({
      status: "ok",
      data: SAMPLE_CASHFLOW,
    });
    vi.spyOn(commands, "listScheduled").mockResolvedValue({
      status: "ok",
      data: [],
    });
    vi.spyOn(commands, "listBudgets").mockResolvedValue({
      status: "ok",
      data: [
        {
          id: "budget-1",
          accountPathPrefix: "Expenses:Business",
          currencyCode: "USD",
          symbol: "$",
          exponent: 2,
          periodType: "Monthly",
          periodStart: "2026-03-01",
          periodEnd: "2026-03-31",
          limitMinor: 2_000_00,
          rollover: false,
          rolloverCarryMinor: 0,
          effectiveLimitMinor: 2_000_00,
          spentMinor: 1_500_00,
          remainingMinor: 500_00,
          dailySafeSpendMinor: 50_00,
          usedPct: "75.0",
          status: "OnTrack",
          isActive: true,
          startDate: null,
          missingFxCurrencies: [],
        },
      ],
    });
    vi.spyOn(commands, "queryEntries").mockResolvedValue({
      status: "ok",
      data: {
        items: [
          {
            id: "je-recent-1",
            entryDate: "2026-03-31",
            description: "Cloud Hosting",
            payee: "Fly.io",
            status: "Posted",
            entryMode: "Quick",
            accountPaths: ["Assets:Bank:Mercury", "Expenses:Business"],
            tags: [],
            primaryCurrency: "USD",
            primarySymbol: "$",
            primaryExponent: 2,
            primaryAmountMinor: -240_00,
            isMultiCurrency: false,
            hasClearedPostings: true,
            hasReconciledPostings: false,
            postingIds: ["p-1", "p-2"],
          },
        ],
        totalCount: 1,
        booksBalanced: true,
      },
    });
    vi.spyOn(commands, "getFxExposure").mockResolvedValue({
      status: "ok",
      data: {
        baseCurrency: "USD",
        baseSymbol: "$",
        baseExponent: 2,
        items: [
          {
            currencyCode: "EUR",
            symbol: "€",
            exponent: 2,
            assetsMinor: 3_600_00,
            liabilitiesMinor: 0,
            netNativeMinor: 3_600_00,
            tradingPositionMinor: 0,
            baseEquivalentMinor: 4_000_00,
            latestRateDecimal: "1.1111",
          },
        ],
        missingFxCurrencies: [],
      },
    });
    vi.spyOn(commands, "listCurrencies").mockResolvedValue({
      status: "ok",
      data: [
        { code: "USD", name: "US Dollar", symbol: "$", exponent: 2, isCustom: false },
        { code: "EUR", name: "Euro", symbol: "€", exponent: 2, isCustom: false },
      ],
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    echartsMocks.init.mockClear();
    echartsMocks.setOption.mockClear();
    echartsMocks.resize.mockClear();
    echartsMocks.dispose.mockClear();
    queryClient.clear();
  });

  it("uses_vault_scoped_query_keys_under_reports_root", () => {
    expect(overviewMetricsQueryKey("vault-1", "SixMonths", null)[0]).toBe("reports");
    expect(overviewMetricsQueryKey("vault-1", "SixMonths", null)).not.toEqual(
      overviewMetricsQueryKey("vault-2", "SixMonths", null),
    );
    expect(overviewMetricsQueryKey("vault-1", "SixMonths", null)[0]).toBe("reports");
    expect(netWorthSeriesQueryKey("vault-1", "SixMonths", null)).not.toEqual(
      netWorthSeriesQueryKey("vault-2", "SixMonths", null),
    );
    expect(cashflowSeriesQueryKey("vault-1", "OneYear", null)[0]).toBe("reports");
  });

  it("renders_5_kpis_switches_panel_tabs_cockpit_modes_and_time_ranges", async () => {
    const user = userEvent.setup();
    renderOverviewPage();

    expect(await screen.findByText("$12,500.00")).toBeInTheDocument();
    expect(screen.getByText("$5,000.00")).toBeInTheDocument();
    expect(screen.getByText("$2,000.00")).toBeInTheDocument();
    expect(screen.getByText("+$3,000.00")).toBeInTheDocument();
    expect(screen.getByText("60.0%")).toBeInTheDocument();
    expect(screen.getByText("+27.3%")).toBeInTheDocument();
    expect(screen.getByText("+25.0%")).toBeInTheDocument();
    expect(screen.getByText("-10.0%")).toBeInTheDocument();

    expect(screen.getByTestId("overview-net-worth-chart")).toHaveAttribute(
      "data-chart-fallback",
      "true",
    );
    expect(screen.getAllByLabelText("Assets:Bank:Mercury").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByLabelText("Assets:Bank:Wise:EUR")).toBeInTheDocument();
    expect(screen.getByText("€3,600.00")).toBeInTheDocument();
    expect(screen.getByText("≈ $4,000.00")).toBeInTheDocument();
    expect(await screen.findByText("Fly.io")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Cashflow" }));
    expect(screen.getByTestId("overview-cashflow-chart")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Expense Mix" }));
    expect(screen.getByTestId("overview-expense-mix-chart")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Budgets" }));
    expect(await screen.findByText("75.0%")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Top Expenses" }));
    expect(screen.getAllByLabelText("Expenses:Business").length).toBeGreaterThanOrEqual(1);
    await user.click(screen.getByRole("button", { name: "FX Exposure" }));
    expect(await screen.findByText("1 EUR = 1.1111 USD")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Charts" }));
    expect(screen.getByTestId("overview-net-worth-chart")).toBeInTheDocument();
    expect(screen.getByTestId("overview-cashflow-chart")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Operations" }));
    expect(screen.queryByTestId("overview-net-worth-chart")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Recent Entries" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "YTD" }));
    await waitFor(() => {
      expect(commands.getNetWorthSeries).toHaveBeenCalledWith("YearToDate", null);
      expect(commands.getCashflowSeries).toHaveBeenCalledWith("YearToDate", null);
    });

    await user.click(screen.getByRole("button", { name: "Charts" }));
    await user.click(screen.getByRole("button", { name: "1M" }));
    await waitFor(() => {
      expect(commands.getCashflowSeries).toHaveBeenCalledWith("OneMonth", null);
      expect(screen.getByText("Daily Cashflow")).toBeInTheDocument();
    });
  });

  it("masks_all_kpi_and_panel_amounts_in_privacy_mode", async () => {
    renderOverviewPage();

    expect(await screen.findByText("$12,500.00")).toBeInTheDocument();

    act(() => {
      useUiStore.getState().setPrivacyMode(true);
    });

    await waitFor(() => {
      expect(screen.queryByText("$12,500.00")).not.toBeInTheDocument();
      expect(screen.queryByText("60.0%")).not.toBeInTheDocument();
      expect(screen.queryByText("€3,600.00")).not.toBeInTheDocument();
      expect(screen.queryByText("+$3,000.00")).not.toBeInTheDocument();
    });

    expect(screen.getAllByText("••••••").length).toBeGreaterThanOrEqual(8);
  });

  it("displays_missing_fx_warning_banner_and_jumps_to_currencies", async () => {
    const user = userEvent.setup();
    vi.spyOn(commands, "getOverviewMetricsForRange").mockResolvedValue({
      status: "ok",
      data: {
        ...SAMPLE_METRICS,
        missingFxCurrencies: ["JPY"],
        liquidityAccounts: [
          {
            accountId: "acc-jpy",
            path: "Assets:Bank:JPY",
            accountType: "Asset",
            nativeCurrency: "JPY",
            nativeSymbol: "¥",
            nativeExponent: 0,
            nativeMinor: 150_000,
            baseEquivalentMinor: null,
          },
        ],
      },
    });

    renderOverviewPage();

    const banner = await screen.findByRole("status", { name: "Missing FX rates warning" });
    expect(within(banner).getByText("JPY")).toBeInTheDocument();
    expect(screen.getByText("Missing FX rate")).toBeInTheDocument();

    await user.click(within(banner).getByRole("button", { name: /Open FX Desk/i }));
    expect(useUiStore.getState().activeRoute).toBe("currencies");
  });

  it("renders_empty_vault_prompt_and_triggers_quick_entry", async () => {
    const user = userEvent.setup();
    let resolveMetrics!: (
      value: Awaited<ReturnType<typeof commands.getOverviewMetricsForRange>>,
    ) => void;
    let resolveNetWorth!: (value: Awaited<ReturnType<typeof commands.getNetWorthSeries>>) => void;
    let resolveCashflow!: (value: Awaited<ReturnType<typeof commands.getCashflowSeries>>) => void;
    vi.spyOn(commands, "getOverviewMetricsForRange").mockReturnValue(
      new Promise((resolve) => {
        resolveMetrics = resolve;
      }),
    );
    vi.spyOn(commands, "getNetWorthSeries").mockReturnValue(
      new Promise((resolve) => {
        resolveNetWorth = resolve;
      }),
    );
    vi.spyOn(commands, "getCashflowSeries").mockReturnValue(
      new Promise((resolve) => {
        resolveCashflow = resolve;
      }),
    );

    renderOverviewPage();

    expect(screen.getByText("Loading overview telemetry...")).toBeInTheDocument();
    expect(
      screen.queryByText("No active Asset or Liability accounts found in this vault."),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("Loading chart telemetry...")).not.toBeInTheDocument();

    act(() => {
      resolveMetrics({
        status: "ok",
        data: {
          ...SAMPLE_METRICS,
          netWorthMinor: 0,
          totalAssetsMinor: 0,
          totalLiabilitiesMinor: 0,
          periodInflowMinor: 0,
          periodOutflowMinor: 0,
          netCashflowMinor: 0,
          savingsRatePct: null,
          netWorthDeltaPct: null,
          inflowDeltaPct: null,
          outflowDeltaPct: null,
          topExpensePaths: [],
          liquidityAccounts: [],
        },
      });
      resolveNetWorth({
        status: "ok",
        data: {
          ...SAMPLE_NET_WORTH,
          points: [],
        },
      });
      resolveCashflow({
        status: "ok",
        data: {
          ...SAMPLE_CASHFLOW,
          points: [],
        },
      });
    });

    expect(await screen.findByText("Vault Ready for First Journal Entry")).toBeInTheDocument();

    await user.click(screen.getAllByRole("button", { name: /New Entry/i })[0] as HTMLElement);
    expect(useUiStore.getState().entryComposerOpen).toBe(true);
  });

  it("masks_echarts_y_axis_and_tooltip_formatters_when_privacy_mode_is_enabled", async () => {
    const user = userEvent.setup();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
      {} as unknown as CanvasRenderingContext2D,
    );

    renderOverviewPage();
    await screen.findByText("$12,500.00");

    await user.click(screen.getByRole("button", { name: "Charts" }));

    await waitFor(() => {
      expect(echartsMocks.setOption.mock.calls.length).toBeGreaterThanOrEqual(2);
    });

    const latestUnmaskedOption = echartsMocks.setOption.mock.calls.at(-2)?.[0] as {
      yAxis: { axisLabel: { formatter: (val: number) => string } };
      tooltip: { formatter: (params: unknown) => string };
    };
    expect(latestUnmaskedOption.yAxis.axisLabel.formatter(12500)).toBe("$ 12.5K");
    expect(latestUnmaskedOption.tooltip.formatter([{ dataIndex: 2 }])).toContain("$12,500.00");

    echartsMocks.setOption.mockClear();
    act(() => {
      useUiStore.getState().setPrivacyMode(true);
    });

    await waitFor(() => {
      expect(echartsMocks.setOption.mock.calls.length).toBeGreaterThanOrEqual(2);
    });

    for (const call of echartsMocks.setOption.mock.calls) {
      const opt = call[0] as {
        yAxis: { axisLabel: { formatter: (val: number) => string } };
        tooltip: { formatter: (params: unknown) => string };
      };
      expect(opt.yAxis.axisLabel.formatter(12500)).toBe("••••••");
      const tooltipHtml = opt.tooltip.formatter([{ dataIndex: 0 }]);
      expect(tooltipHtml).toContain("••••••");
      expect(tooltipHtml).not.toContain("$");
    }
  });

  it("renders_due_scheduled_entries_in_control_panel_posts_entry_and_respects_privacy_mode", async () => {
    const user = userEvent.setup();
    vi.spyOn(commands, "listScheduled").mockResolvedValue({
      status: "ok",
      data: [
        {
          id: "sched-1",
          title: "Office Lease",
          frequency: "Monthly",
          nextDueDate: "2026-03-31",
          isOverdue: false,
          isDueToday: true,
          daysUntilDue: 0,
          template: {
            kind: "Expense",
            description: "Monthly studio rent",
            payee: "Studio Landlord",
            fromAccountId: "acc-checking",
            toAccountId: "acc-rent",
            amountExpression: "890.00",
            currencyCode: "USD",
            tags: ["rent"],
          },
          fromAccountPath: "Assets:Bank:Mercury",
          toAccountPath: "Expenses:Office:Rent",
          autoPost: true,
          isActive: true,
          anchorDay: null,
          endDate: null,
        },
      ],
    });
    const postSpy = vi.spyOn(commands, "postScheduledNow").mockResolvedValue({
      status: "ok",
      data: {
        id: "je-1",
        entryDate: "2026-03-31",
        description: "Monthly studio rent",
        payee: "Studio Landlord",
        status: "Posted",
        entryMode: "Quick",
        referenceNo: "",
        reversalOfId: null,
        reversedById: null,
        createdAt: "2026-03-31T00:00:00Z",
        updatedAt: "2026-03-31T00:00:00Z",
        tags: [],
        postings: [],
      },
    });

    renderOverviewPage();

    const scheduledTab = await screen.findByRole("button", { name: /Scheduled/i });
    expect(await within(scheduledTab).findByText("1")).toBeInTheDocument();
    await user.click(scheduledTab);

    expect(await screen.findByText("Office Lease")).toBeInTheDocument();
    expect(screen.getByText("Due Today")).toBeInTheDocument();
    expect(screen.getByText("$890.00")).toBeInTheDocument();

    act(() => {
      useUiStore.getState().setPrivacyMode(true);
    });
    await waitFor(() => {
      expect(screen.queryByText("$890.00")).not.toBeInTheDocument();
    });

    act(() => {
      useUiStore.getState().setPrivacyMode(false);
    });
    await screen.findByText("$890.00");

    await user.click(screen.getByRole("button", { name: /Post Now/i }));
    await waitFor(() => {
      expect(postSpy).toHaveBeenCalledWith("sched-1", null);
    });

    await user.click(screen.getByRole("button", { name: /^Planning$/i }));
    expect(useUiStore.getState().activeRoute).toBe("planning");
  });
});
