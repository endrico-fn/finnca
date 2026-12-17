import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cashflowSeriesQueryKey,
  netWorthSeriesQueryKey,
  OVERVIEW_QUERY_ROOT,
  OverviewPage,
  overviewMetricsQueryKey,
} from "@/features/overview";
import {
  type CashflowSeries,
  commands,
  type NetWorthSeries,
  type OverviewMetrics_Serialize,
} from "@/lib/bindings";
import { queryClient } from "@/lib/queryClient";
import { useSessionStore } from "@/stores/sessionStore";
import { useUiStore } from "@/stores/uiStore";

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

    vi.spyOn(commands, "getOverviewMetrics").mockResolvedValue({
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
    expect(OVERVIEW_QUERY_ROOT[0]).toBe("reports");
    expect(overviewMetricsQueryKey("vault-1", null)).not.toEqual(
      overviewMetricsQueryKey("vault-2", null),
    );
    expect(overviewMetricsQueryKey("vault-1", null)[0]).toBe("reports");
    expect(netWorthSeriesQueryKey("vault-1", "SixMonths", null)).not.toEqual(
      netWorthSeriesQueryKey("vault-2", "SixMonths", null),
    );
    expect(cashflowSeriesQueryKey("vault-1", "OneYear", null)[0]).toBe("reports");
  });

  it("renders_kpis_charts_and_switches_time_range_tabs", async () => {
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

    // Chart fallback containers render cleanly in jsdom
    expect(screen.getByTestId("overview-net-worth-chart")).toHaveAttribute(
      "data-chart-fallback",
      "true",
    );
    expect(screen.getByTestId("overview-cashflow-chart")).toHaveAttribute(
      "data-chart-fallback",
      "true",
    );

    // Top expense paths & liquidity accounts render flat colon paths
    expect(screen.getByTitle("Expenses:Business")).toBeInTheDocument();
    expect(screen.getByTitle("Assets:Bank:Mercury")).toBeInTheDocument();
    expect(screen.getByTitle("Assets:Bank:Wise:EUR")).toBeInTheDocument();
    expect(screen.getByText("€3,600.00")).toBeInTheDocument();
    expect(screen.getByText("≈ $4,000.00")).toBeInTheDocument();

    // Switch range tab to YTD
    const ytdTab = screen.getByRole("tab", { name: "YTD" });
    await user.click(ytdTab);

    await waitFor(() => {
      expect(commands.getNetWorthSeries).toHaveBeenCalledWith("YearToDate", null);
      expect(commands.getCashflowSeries).toHaveBeenCalledWith("YearToDate", null);
    });

    // Switch range tab to 1M (daily cashflow subtitle)
    await user.click(screen.getByRole("tab", { name: "1M" }));
    await waitFor(() => {
      expect(commands.getCashflowSeries).toHaveBeenCalledWith("OneMonth", null);
      expect(
        screen.getByText("Daily operating inflow, outflow, and net surplus"),
      ).toBeInTheDocument();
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
    vi.spyOn(commands, "getOverviewMetrics").mockResolvedValue({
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

  it("renders_empty_vault_prompt_and_triggers_quick_entry_and_drilldowns", async () => {
    const user = userEvent.setup();
    vi.spyOn(commands, "getOverviewMetrics").mockResolvedValue({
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
        liquidityAccounts: [
          {
            accountId: "acc-cash",
            path: "Assets:Cash",
            accountType: "Asset",
            nativeCurrency: "USD",
            nativeSymbol: "$",
            nativeExponent: 2,
            nativeMinor: 0,
            baseEquivalentMinor: 0,
          },
        ],
      },
    });
    vi.spyOn(commands, "getNetWorthSeries").mockResolvedValue({
      status: "ok",
      data: {
        ...SAMPLE_NET_WORTH,
        points: [],
      },
    });
    vi.spyOn(commands, "getCashflowSeries").mockResolvedValue({
      status: "ok",
      data: {
        ...SAMPLE_CASHFLOW,
        points: [],
      },
    });

    renderOverviewPage();

    expect(await screen.findByText("Vault Ready for First Journal Entry")).toBeInTheDocument();

    // Clicking liquidity account navigates to Ledger filtered to that account
    await user.click(screen.getByTitle("Assets:Cash"));
    expect(useUiStore.getState().activeRoute).toBe("ledger");
    expect(useUiStore.getState().ledgerAccountPrefixFilter).toBe("Assets:Cash");

    // Clicking + New Entry opens the global floating composer without changing route
    await user.click(screen.getAllByRole("button", { name: /New Entry/i })[0] as HTMLElement);
    expect(useUiStore.getState().entryComposerOpen).toBe(true);
  });

  it("masks_echarts_y_axis_and_tooltip_formatters_when_privacy_mode_is_enabled", async () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
      {} as unknown as CanvasRenderingContext2D,
    );

    renderOverviewPage();
    await screen.findByText("$12,500.00");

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

  it("renders_due_scheduled_entries_widget_posts_entry_and_respects_privacy_mode", async () => {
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
