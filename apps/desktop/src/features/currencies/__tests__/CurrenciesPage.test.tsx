import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  allCurrenciesQueryKey,
  CurrenciesPage,
  FX_QUERY_KEY,
  fxExposureQueryKey,
  fxRatesQueryKey,
  RecordFxRateModal,
} from "@/features/currencies";
import {
  type CurrencyDef,
  commands,
  type FxExposureReport_Serialize,
  type FxRateRecord,
  type VaultCurrencyItem,
  type VaultSettings_Serialize,
} from "@/lib/bindings";
import { CURRENCIES_QUERY_KEY } from "@/lib/currencies";
import { queryClient } from "@/lib/queryClient";
import { useSessionStore } from "@/stores/sessionStore";
import { useUiStore } from "@/stores/uiStore";

const TEST_SETTINGS: VaultSettings_Serialize = {
  baseCurrency: "IDR",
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

const TEST_ACTIVE_CURRENCIES: CurrencyDef[] = [
  { code: "IDR", name: "Indonesian Rupiah", symbol: "Rp", exponent: 0, isCustom: false },
  { code: "USD", name: "US Dollar", symbol: "$", exponent: 2, isCustom: false },
  { code: "EUR", name: "Euro", symbol: "€", exponent: 2, isCustom: false },
];

const TEST_ALL_CURRENCIES: VaultCurrencyItem[] = [
  {
    code: "IDR",
    name: "Indonesian Rupiah",
    symbol: "Rp",
    exponent: 0,
    isCustom: false,
    isActive: true,
    isBase: true,
    postingCount: 10,
  },
  {
    code: "USD",
    name: "US Dollar",
    symbol: "$",
    exponent: 2,
    isCustom: false,
    isActive: true,
    isBase: false,
    postingCount: 4,
  },
  {
    code: "SGD",
    name: "Singapore Dollar",
    symbol: "S$",
    exponent: 2,
    isCustom: false,
    isActive: true,
    isBase: false,
    postingCount: 0,
  },
  {
    code: "JPY",
    name: "Japanese Yen",
    symbol: "¥",
    exponent: 0,
    isCustom: false,
    isActive: false,
    isBase: false,
    postingCount: 0,
  },
];

const TEST_FX_RATES: FxRateRecord[] = [
  {
    id: "fx-manual-1",
    fromCurrency: "USD",
    toCurrency: "IDR",
    rateDecimal: "16100",
    rateType: "Spot",
    observedAt: "2026-03-10",
    source: "manual",
    canDelete: true,
  },
  {
    id: "fx-tx-1",
    fromCurrency: "USD",
    toCurrency: "IDR",
    rateDecimal: "16000",
    rateType: "Executed",
    observedAt: "2026-03-05",
    source: "transaction",
    canDelete: false,
  },
];

const TEST_EXPOSURE: FxExposureReport_Serialize = {
  baseCurrency: "IDR",
  baseSymbol: "Rp",
  baseExponent: 0,
  items: [
    {
      currencyCode: "IDR",
      symbol: "Rp",
      exponent: 0,
      assetsMinor: 50_000_000,
      liabilitiesMinor: 5_000_000,
      netNativeMinor: 45_000_000,
      tradingPositionMinor: -16_000_000,
      baseEquivalentMinor: 45_000_000,
      latestRateDecimal: "1",
    },
    {
      currencyCode: "USD",
      symbol: "$",
      exponent: 2,
      assetsMinor: 200_000,
      liabilitiesMinor: 0,
      netNativeMinor: 200_000,
      tradingPositionMinor: 100_000,
      baseEquivalentMinor: 32_200_000,
      latestRateDecimal: "16100",
    },
    {
      currencyCode: "EUR",
      symbol: "€",
      exponent: 2,
      assetsMinor: 50_000,
      liabilitiesMinor: 0,
      netNativeMinor: 50_000,
      tradingPositionMinor: 0,
      baseEquivalentMinor: null,
      latestRateDecimal: null,
    },
  ],
  missingFxCurrencies: ["EUR"],
};

function renderCurrenciesPage() {
  return render(
    <QueryClientProvider client={queryClient}>
      <CurrenciesPage baseCurrency="IDR" />
    </QueryClientProvider>,
  );
}

describe("CurrenciesPage Multi-Currency & FX Desk", () => {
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
        baseCurrency: "IDR",
        timeoutSeconds: 900,
        accountCount: 6,
        settings: TEST_SETTINGS,
      },
      vaults: [],
      activeVaultId: "vault-1",
      warningSeconds: null,
      lockReason: null,
    });

    useUiStore.setState({
      activeRoute: "currencies",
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

    vi.spyOn(commands, "listCurrencies").mockResolvedValue({
      status: "ok",
      data: TEST_ACTIVE_CURRENCIES,
    });
    vi.spyOn(commands, "listAllCurrencies").mockResolvedValue({
      status: "ok",
      data: TEST_ALL_CURRENCIES,
    });
    vi.spyOn(commands, "listFxRates").mockResolvedValue({
      status: "ok",
      data: TEST_FX_RATES,
    });
    vi.spyOn(commands, "getFxExposure").mockResolvedValue({
      status: "ok",
      data: TEST_EXPOSURE,
    });
  });

  afterEach(() => {
    Element.prototype.hasPointerCapture = originalHasPointerCapture;
    Element.prototype.releasePointerCapture = originalReleasePointerCapture;
    HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
    vi.restoreAllMocks();
    queryClient.clear();
  });

  it("uses_vault_scoped_query_keys_under_currencies_and_fx_prefixes", () => {
    expect(FX_QUERY_KEY[0]).toBe("fx");
    expect(CURRENCIES_QUERY_KEY[0]).toBe("currencies");
    expect(allCurrenciesQueryKey("vault-1")).not.toEqual(allCurrenciesQueryKey("vault-2"));
    expect(allCurrenciesQueryKey("vault-1")[0]).toBe("currencies");
    expect(fxExposureQueryKey("vault-1")).not.toEqual(fxExposureQueryKey("vault-2"));
    expect(fxExposureQueryKey("vault-1")[0]).toBe("fx");
    expect(
      fxRatesQueryKey("vault-1", { fromCurrency: null, toCurrency: null, limit: 200 })[0],
    ).toBe("fx");
  });

  it("renders_fx_exposure_trend_chart_and_privacy_masking", async () => {
    renderCurrenciesPage();

    expect(await screen.findByText("Rp 50,000,000")).toBeInTheDocument();
    expect(screen.getByText("$2,000.00")).toBeInTheDocument();
    expect(screen.getByText("+Rp 32,200,000")).toBeInTheDocument();
    expect(screen.getByText("1 USD = 16100 IDR")).toBeInTheDocument();
    expect(screen.getByText("Missing Rate · Set")).toBeInTheDocument();
    expect(screen.getByTestId("fx-trend-chart")).toHaveAttribute("data-chart-fallback", "true");

    act(() => {
      useUiStore.getState().setPrivacyMode(true);
    });
    await waitFor(() => {
      expect(screen.queryByText("Rp 50,000,000")).not.toBeInTheDocument();
      expect(screen.queryByText("$2,000.00")).not.toBeInTheDocument();
    });
  });

  it("records_and_deletes_manual_fx_rates", async () => {
    const user = userEvent.setup();
    const recordSpy = vi.spyOn(commands, "recordFxRate").mockResolvedValue({
      status: "ok",
      data: {
        id: "fx-new",
        fromCurrency: "USD",
        toCurrency: "IDR",
        rateDecimal: "16250",
        rateType: "Closing",
        observedAt: "2026-03-20",
        source: "manual",
        canDelete: true,
      },
    });
    const deleteSpy = vi.spyOn(commands, "deleteFxRate").mockResolvedValue({
      status: "ok",
      data: null,
    });

    renderCurrenciesPage();
    await screen.findByText("Rp 50,000,000");

    await user.click(screen.getByRole("button", { name: /Record FX Rate/i }));
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByRole("heading", { name: "Record FX Rate Snapshot" }),
    ).toBeInTheDocument();

    const rateInput = within(dialog).getByLabelText(/Exchange Rate/i);
    await user.type(rateInput, "16250");

    await user.click(within(dialog).getByRole("combobox", { name: "Rate Type" }));
    await user.click(await screen.findByRole("option", { name: /Closing/i }));

    const dateInput = within(dialog).getByLabelText(/Observed Date/i);
    await user.clear(dateInput);
    await user.type(dateInput, "2026-03-20");

    await user.click(within(dialog).getByRole("button", { name: "Record Rate" }));

    await waitFor(() => {
      expect(recordSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          toCurrency: "IDR",
          rateDecimal: "16250",
          rateType: "Closing",
          observedAt: "2026-03-20",
        }),
      );
    });

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    const deleteBtn = screen.getByRole("button", {
      name: "Delete FX rate USD to IDR on 2026-03-10",
    });
    await user.click(deleteBtn);

    const confirmDialog = await screen.findByRole("dialog", { name: "Delete FX Rate Snapshot" });
    await user.click(within(confirmDialog).getByRole("button", { name: "Confirm Delete" }));

    await waitFor(() => {
      expect(deleteSpy).toHaveBeenCalledWith("fx-manual-1");
    });
    expect(screen.getByText("Locked")).toBeInTheDocument();
  });

  it("manages_currency_catalog_toggles_and_adds_custom_currency", async () => {
    const user = userEvent.setup();
    const sgdCurrency = TEST_ALL_CURRENCIES[2];
    if (!sgdCurrency) {
      throw new Error("Expected SGD fixture");
    }
    const toggleSpy = vi.spyOn(commands, "setCurrencyActive").mockResolvedValue({
      status: "ok",
      data: {
        ...sgdCurrency,
        isActive: false,
      },
    });
    const addCustomSpy = vi.spyOn(commands, "addCustomCurrency").mockResolvedValue({
      status: "ok",
      data: {
        code: "BTC",
        name: "Bitcoin",
        symbol: "₿",
        exponent: 8,
        isCustom: true,
        isActive: true,
        isBase: false,
        postingCount: 0,
      },
    });

    renderCurrenciesPage();
    await screen.findByText("Rp 50,000,000");

    await user.click(screen.getByRole("tab", { name: /Currency Catalog/i }));
    expect(await screen.findByText("Indonesian Rupiah")).toBeInTheDocument();

    expect(screen.getByRole("button", { name: "Deactivate IDR" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Deactivate USD" })).toBeDisabled();

    await user.click(screen.getByRole("button", { name: "Deactivate SGD" }));
    await waitFor(() => {
      expect(toggleSpy).toHaveBeenCalledWith("SGD", false);
    });

    await user.click(screen.getByRole("button", { name: /Add Custom Currency/i }));
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByRole("heading", { name: "Add Custom Currency" }),
    ).toBeInTheDocument();

    await user.type(within(dialog).getByLabelText(/^Code/i), "btc");
    await user.type(within(dialog).getByLabelText(/^Symbol/i), "₿");
    await user.type(within(dialog).getByLabelText(/Currency Name/i), "Bitcoin");
    await user.click(within(dialog).getByRole("combobox", { name: "Minor-Unit Exponent" }));
    await user.click(await screen.findByRole("option", { name: /8 \(10\^-8\)/i }));

    await user.click(within(dialog).getByRole("button", { name: "Save Currency" }));

    await waitFor(() => {
      expect(addCustomSpy).toHaveBeenCalledWith({
        code: "BTC",
        name: "Bitcoin",
        symbol: "₿",
        exponent: 8,
      });
    });
  });

  it("filters_fx_rates_by_pair_and_prefills_missing_rate_modal", async () => {
    const user = userEvent.setup();
    renderCurrenciesPage();

    await screen.findByText("Rp 50,000,000");

    await user.click(screen.getByRole("combobox", { name: "Filter source currency" }));
    await user.click(await screen.findByRole("option", { name: "USD" }));

    await waitFor(() => {
      expect(commands.listFxRates).toHaveBeenLastCalledWith({
        fromCurrency: "USD",
        toCurrency: null,
        limit: 200,
      });
    });

    await user.click(screen.getByRole("button", { name: /Missing Rate · Set/i }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("1 EUR = ? IDR")).toBeInTheDocument();
  });

  it("preserves_fx_modal_inputs_when_currencies_refresh_mid_edit_and_resets_on_reopen", async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();

    const { rerender } = render(
      <RecordFxRateModal
        open={true}
        onOpenChange={onOpenChange}
        currencies={[...TEST_ACTIVE_CURRENCIES]}
        baseCurrency="IDR"
      />,
    );

    const dialog = await screen.findByRole("dialog");
    const rateInput = within(dialog).getByLabelText(/Exchange Rate/i);
    await user.type(rateInput, "16300");
    expect(rateInput).toHaveValue("16300");

    rerender(
      <RecordFxRateModal
        open={true}
        onOpenChange={onOpenChange}
        currencies={[...TEST_ACTIVE_CURRENCIES]}
        baseCurrency="IDR"
      />,
    );
    expect(within(screen.getByRole("dialog")).getByLabelText(/Exchange Rate/i)).toHaveValue(
      "16300",
    );

    rerender(
      <RecordFxRateModal
        open={false}
        onOpenChange={onOpenChange}
        currencies={[...TEST_ACTIVE_CURRENCIES]}
        baseCurrency="IDR"
      />,
    );
    rerender(
      <RecordFxRateModal
        open={true}
        onOpenChange={onOpenChange}
        currencies={[...TEST_ACTIVE_CURRENCIES]}
        baseCurrency="IDR"
      />,
    );
    expect(within(await screen.findByRole("dialog")).getByLabelText(/Exchange Rate/i)).toHaveValue(
      "",
    );
  });
});
