import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ACCOUNTS_QUERY_KEY, AccountsPage } from "@/features/accounts";
import {
  compareBalanceSortValues,
  computeSortableBalanceValue,
} from "@/features/accounts/accountMeta";
import {
  type AccountListItem_Serialize,
  type CurrencyDef,
  commands,
  type VaultSettings_Serialize,
} from "@/lib/bindings";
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

const TEST_CURRENCIES: CurrencyDef[] = [
  { code: "IDR", name: "Indonesian Rupiah", symbol: "Rp", exponent: 0, isCustom: false },
  { code: "USD", name: "US Dollar", symbol: "$", exponent: 2, isCustom: false },
  { code: "EUR", name: "Euro", symbol: "€", exponent: 2, isCustom: false },
];

const SAMPLE_ACCOUNTS: AccountListItem_Serialize[] = [
  {
    id: "acc-bca",
    path: "Assets:Bank:BCA",
    accountType: "Asset",
    currencyCode: "IDR",
    description: "Main Rupiah checking",
    isSystem: false,
    isPlaceholder: false,
    cashFlowActivity: "Operating",
    isCashEquivalent: true,
    isArchived: false,
    childCount: 0,
    createdAt: "2026-01-01T00:00:00Z",
    balances: [
      {
        currencyCode: "IDR",
        symbol: "Rp",
        exponent: 0,
        amountMinor: 15_000_000,
        baseEquivalentMinor: 15_000_000,
      },
    ],
    rollupBalances: [],
    rollupBaseTotalMinor: null,
    postingCount: 12,
    lastActivityDate: "2026-03-01",
  },
  {
    id: "acc-wise",
    path: "Assets:Bank:Wise:USD",
    accountType: "Asset",
    currencyCode: "USD",
    description: "International dollar treasury",
    isSystem: false,
    isPlaceholder: false,
    cashFlowActivity: "Operating",
    isCashEquivalent: true,
    isArchived: false,
    childCount: 0,
    createdAt: "2026-01-02T00:00:00Z",
    balances: [
      {
        currencyCode: "USD",
        symbol: "$",
        exponent: 2,
        amountMinor: 250_000,
        baseEquivalentMinor: 4_000_000_000,
      },
    ],
    rollupBalances: [],
    rollupBaseTotalMinor: null,
    postingCount: 4,
    lastActivityDate: "2026-03-04",
  },
  {
    id: "acc-cloud",
    path: "Expenses:Business:Cloud",
    accountType: "Expense",
    currencyCode: null,
    description: "Server hosting & compute",
    isSystem: false,
    isPlaceholder: false,
    cashFlowActivity: "Operating",
    isCashEquivalent: false,
    isArchived: false,
    childCount: 0,
    createdAt: "2026-01-03T00:00:00Z",
    balances: [
      {
        currencyCode: "USD",
        symbol: "$",
        exponent: 2,
        amountMinor: 12_550,
        baseEquivalentMinor: 2_008_000,
      },
    ],
    rollupBalances: [],
    rollupBaseTotalMinor: null,
    postingCount: 6,
    lastActivityDate: "2026-03-05",
  },
];

const ARCHIVED_ACCOUNT: AccountListItem_Serialize = {
  id: "acc-legacy",
  path: "Assets:Bank:Legacy",
  accountType: "Asset",
  currencyCode: "IDR",
  description: "Closed legacy account",
  isSystem: false,
  isPlaceholder: false,
  cashFlowActivity: "Operating",
  isCashEquivalent: true,
  isArchived: true,
  childCount: 0,
  createdAt: "2025-12-01T00:00:00Z",
  balances: [],
  rollupBalances: [],
  rollupBaseTotalMinor: null,
  postingCount: 0,
  lastActivityDate: null,
};

const SYSTEM_FX_ACCOUNT: AccountListItem_Serialize = {
  id: "acc-fx-usd",
  path: "Trading:FX:USD",
  accountType: "Trading",
  currencyCode: "USD",
  description: "Automated FX clearing account",
  isSystem: true,
  isPlaceholder: false,
  cashFlowActivity: "Operating",
  isCashEquivalent: false,
  isArchived: false,
  childCount: 0,
  createdAt: "2026-01-01T00:00:00Z",
  balances: [
    {
      currencyCode: "USD",
      symbol: "$",
      exponent: 2,
      amountMinor: -250_000,
      baseEquivalentMinor: null,
    },
  ],
  rollupBalances: [],
  rollupBaseTotalMinor: null,
  postingCount: 2,
  lastActivityDate: "2026-03-04",
};

function renderAccountsPage() {
  return render(
    <QueryClientProvider client={queryClient}>
      <AccountsPage />
    </QueryClientProvider>,
  );
}

describe("AccountsPage Flat Path Directory", () => {
  const originalHasPointerCapture = Element.prototype.hasPointerCapture;
  const originalReleasePointerCapture = Element.prototype.releasePointerCapture;
  const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
  const originalWindowScrollTo = window.scrollTo;

  beforeEach(() => {
    queryClient.clear();

    Element.prototype.hasPointerCapture = () => false;
    Element.prototype.releasePointerCapture = () => {};
    HTMLElement.prototype.scrollIntoView = () => {};
    window.scrollTo = () => {};

    useSessionStore.setState({
      status: "unlocked",
      session: {
        vaultId: "vault-1",
        vaultName: "Studio Books",
        filePath: "/tmp/studio.finnca",
        baseCurrency: "IDR",
        timeoutSeconds: 900,
        accountCount: 3,
        settings: TEST_SETTINGS,
      },
      vaults: [],
      activeVaultId: "vault-1",
      warningSeconds: null,
      lockReason: null,
    });

    useUiStore.setState({
      activeRoute: "accounts",
      activeAccountRegisterId: null,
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
      data: TEST_CURRENCIES,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    queryClient.clear();

    Element.prototype.hasPointerCapture = originalHasPointerCapture;
    Element.prototype.releasePointerCapture = originalReleasePointerCapture;
    HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
    window.scrollTo = originalWindowScrollTo;
  });

  it("renders_flat_path_list_without_tree_elements", async () => {
    vi.spyOn(commands, "listAccounts").mockResolvedValue({
      status: "ok",
      data: SAMPLE_ACCOUNTS,
    });

    const { container } = renderAccountsPage();

    await waitFor(() => {
      expect(container.querySelector('[aria-label="Assets:Bank:BCA"]')).toBeInTheDocument();
    });

    expect(container.querySelector('[aria-label="Assets:Bank:Wise:USD"]')).toBeInTheDocument();
    expect(container.querySelector('[aria-label="Expenses:Business:Cloud"]')).toBeInTheDocument();

    expect(screen.getByText("Rp 15,000,000")).toBeInTheDocument();
    expect(screen.getByText("$2,500.00")).toBeInTheDocument();
    expect(screen.getByText("$125.50")).toBeInTheDocument();

    expect(screen.getByText("3 accounts")).toBeInTheDocument();
    expect(screen.queryAllByRole("tree")).toHaveLength(0);
    expect(screen.queryAllByRole("treeitem")).toHaveLength(0);
  });

  it("fuzzy_search_and_type_tabs_filter_accounts", async () => {
    const user = userEvent.setup();
    vi.spyOn(commands, "listAccounts").mockResolvedValue({
      status: "ok",
      data: SAMPLE_ACCOUNTS,
    });

    const { container } = renderAccountsPage();

    await waitFor(() => {
      expect(container.querySelector('[aria-label="Assets:Bank:BCA"]')).toBeInTheDocument();
    });

    const searchInput = screen.getByPlaceholderText("Filter path (e.g. a:b:bca or cloud)...");
    await user.type(searchInput, "a:b:bca");

    expect(container.querySelector('[aria-label="Assets:Bank:BCA"]')).toBeInTheDocument();
    expect(container.querySelector('[aria-label="Assets:Bank:Wise:USD"]')).not.toBeInTheDocument();
    expect(
      container.querySelector('[aria-label="Expenses:Business:Cloud"]'),
    ).not.toBeInTheDocument();
    expect(screen.getByText("1 account")).toBeInTheDocument();

    await user.clear(searchInput);
    await user.click(screen.getByRole("button", { name: "Expenses" }));

    expect(container.querySelector('[aria-label="Expenses:Business:Cloud"]')).toBeInTheDocument();
    expect(container.querySelector('[aria-label="Assets:Bank:BCA"]')).not.toBeInTheDocument();
    expect(container.querySelector('[aria-label="Assets:Bank:Wise:USD"]')).not.toBeInTheDocument();
    expect(screen.getByText("1 account")).toBeInTheDocument();
  });

  it("privacy_mode_masks_account_balances", async () => {
    vi.spyOn(commands, "listAccounts").mockResolvedValue({
      status: "ok",
      data: SAMPLE_ACCOUNTS,
    });

    useUiStore.getState().setPrivacyMode(true);
    const { container } = renderAccountsPage();

    await waitFor(() => {
      expect(container.querySelector('[aria-label="Assets:Bank:BCA"]')).toBeInTheDocument();
    });

    const masks = screen.getAllByText("••••••");
    expect(masks.length).toBeGreaterThanOrEqual(3);
    expect(screen.queryByText("Rp 15,000,000")).not.toBeInTheDocument();
    expect(screen.queryByText("$2,500.00")).not.toBeInTheDocument();
    expect(screen.queryByText("$125.50")).not.toBeInTheDocument();
  });

  it("create_account_modal_submits_with_opening_balance", async () => {
    const user = userEvent.setup();
    vi.spyOn(commands, "listAccounts").mockResolvedValue({
      status: "ok",
      data: SAMPLE_ACCOUNTS,
    });

    const createdAccount: AccountListItem_Serialize = {
      id: "acc-new-wise",
      path: "Assets:Bank:Wise",
      accountType: "Asset",
      currencyCode: "USD",
      description: "Multi-region treasury",
      isSystem: false,
      isPlaceholder: false,
      cashFlowActivity: "Operating",
      isCashEquivalent: true,
      isArchived: false,
      childCount: 0,
      createdAt: "2026-03-06T00:00:00Z",
      balances: [
        {
          currencyCode: "USD",
          symbol: "$",
          exponent: 2,
          amountMinor: 50_000,
          baseEquivalentMinor: null,
        },
      ],
      rollupBalances: [],
      rollupBaseTotalMinor: null,
      postingCount: 1,
      lastActivityDate: "2026-03-06",
    };

    const createAccountSpy = vi.spyOn(commands, "createAccount").mockResolvedValue({
      status: "ok",
      data: createdAccount,
    });

    renderAccountsPage();

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "+ New Account" })).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "+ New Account" }));

    const dialog = screen.getByRole("dialog");
    const pathInput = within(dialog).getByLabelText(/account path/i);
    await user.type(pathInput, "Assets:Bank:Wise");

    const currencyCombobox = within(dialog).getByRole("button", { name: /account currency/i });
    await user.click(currencyCombobox);
    await user.click(screen.getByRole("option", { name: /USD.*US Dollar/i }));

    await user.click(within(dialog).getByRole("button", { name: /opening balance/i }));
    const openingAmountInput = within(dialog).getByLabelText(/opening balance amount/i);
    await user.type(openingAmountInput, "500.00");

    const openingDateInput = within(dialog).getByLabelText(/opening date/i);
    const expectedDate = (openingDateInput as HTMLInputElement).value;
    expect(expectedDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    await user.click(within(dialog).getByRole("button", { name: "Create Account" }));

    await waitFor(() => {
      expect(createAccountSpy).toHaveBeenCalledTimes(1);
    });

    expect(createAccountSpy).toHaveBeenCalledWith({
      path: "Assets:Bank:Wise",
      currencyCode: "USD",
      description: "",
      openingBalanceExpression: "500.00",
      openingBalanceDate: expectedDate,
      openingBalanceCurrency: null,
      isPlaceholder: false,
      cashFlowActivity: null,
      isCashEquivalent: null,
    });
  });

  it("create_account_modal_submits_classification_overrides", async () => {
    const user = userEvent.setup();
    const createAccountSpy = vi.spyOn(commands, "createAccount").mockResolvedValue({
      status: "ok",
      data: SAMPLE_ACCOUNTS[0] as AccountListItem_Serialize,
    });

    renderAccountsPage();

    await user.click(await screen.findByRole("button", { name: "+ New Account" }));
    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByLabelText(/account path/i), "Assets:Bank:Brokerage");

    await user.click(within(dialog).getByLabelText("Cash flow activity"));
    await user.click(await screen.findByRole("option", { name: /Investing/i }));

    await user.click(within(dialog).getByLabelText("Cash equivalent"));
    await user.click(await screen.findByRole("option", { name: /Non-cash asset/i }));

    await user.click(within(dialog).getByRole("button", { name: "Create Account" }));

    await waitFor(() => {
      expect(createAccountSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          path: "Assets:Bank:Brokerage",
          cashFlowActivity: "Investing",
          isCashEquivalent: false,
        }),
      );
    });
  });

  it("clicking_edit_button_opens_floating_drawer_with_rename_and_archive", async () => {
    const user = userEvent.setup();
    vi.spyOn(commands, "listAccounts").mockResolvedValue({
      status: "ok",
      data: SAMPLE_ACCOUNTS,
    });

    const updateAccountSpy = vi.spyOn(commands, "updateAccount").mockResolvedValue({
      status: "ok",
      data: {
        ...(SAMPLE_ACCOUNTS[0] as AccountListItem_Serialize),
        path: "Assets:Bank:BCA-Primary",
        description: "Updated checking",
      },
    });
    const archiveAccountSpy = vi.spyOn(commands, "archiveAccount").mockResolvedValue({
      status: "ok",
      data: {
        ...(SAMPLE_ACCOUNTS[0] as AccountListItem_Serialize),
        isArchived: true,
      },
    });

    const { container } = renderAccountsPage();

    await waitFor(() => {
      expect(container.querySelector('[aria-label="Assets:Bank:BCA"]')).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "Edit account Assets:Bank:BCA" }));

    const drawer = await screen.findByRole("dialog");
    const editPathInput = within(drawer).getByLabelText(/account path/i);
    await user.clear(editPathInput);
    await user.type(editPathInput, "Assets:Bank:BCA-Primary");
    await user.click(within(drawer).getByLabelText("Cash flow activity"));
    await user.click(await screen.findByRole("option", { name: /Financing/i }));
    await user.click(within(drawer).getByRole("button", { name: "Save Changes" }));

    await waitFor(() => {
      expect(updateAccountSpy).toHaveBeenCalledWith({
        id: "acc-bca",
        path: "Assets:Bank:BCA-Primary",
        description: "Main Rupiah checking",
        isPlaceholder: false,
        currencyCode: null,
        cashFlowActivity: "Financing",
        isCashEquivalent: null,
        cascadeChildren: true,
      });
    });

    await user.click(within(drawer).getByRole("button", { name: "Archive Account" }));
    await waitFor(() => {
      expect(archiveAccountSpy).toHaveBeenCalledWith("acc-bca", true, false);
    });
  });

  it("toggles_archived_and_fx_clearing_filters_live", async () => {
    const user = userEvent.setup();
    const listAccountsSpy = vi
      .spyOn(commands, "listAccounts")
      .mockImplementation(async (filter) => {
        const items = [...SAMPLE_ACCOUNTS];
        if (filter.includeArchived) {
          items.push(ARCHIVED_ACCOUNT);
        }
        if (filter.includeSystem) {
          items.push(SYSTEM_FX_ACCOUNT);
        }
        return { status: "ok", data: items };
      });

    const { container } = renderAccountsPage();

    await waitFor(() => {
      expect(listAccountsSpy).toHaveBeenCalledWith({
        accountType: null,
        search: null,
        includeArchived: false,
        includeSystem: false,
      });
    });

    await user.click(screen.getByRole("button", { name: "Show Archived" }));
    await waitFor(() => {
      expect(container.querySelector('[aria-label="Assets:Bank:Legacy"]')).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "Show FX Clearing" }));
    await waitFor(() => {
      expect(container.querySelector('[aria-label="Trading:FX:USD"]')).toBeInTheDocument();
    });
  });

  it("renders_base_equivalent_under_foreign_balances_and_masks_both_in_privacy_mode", async () => {
    vi.spyOn(commands, "listAccounts").mockResolvedValue({
      status: "ok",
      data: SAMPLE_ACCOUNTS,
    });

    const { rerender } = renderAccountsPage();

    await waitFor(() => {
      expect(screen.getByText("$2,500.00")).toBeInTheDocument();
    });

    expect(screen.getByText("≈ Rp 4,000,000,000")).toBeInTheDocument();
    expect(screen.getByText("≈ Rp 2,008,000")).toBeInTheDocument();

    act(() => {
      useUiStore.getState().setPrivacyMode(true);
    });
    rerender(
      <QueryClientProvider client={queryClient}>
        <AccountsPage />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.queryByText("≈ Rp 4,000,000,000")).not.toBeInTheDocument();
    });
    expect(screen.queryByText("≈ Rp 2,008,000")).not.toBeInTheDocument();
    expect(screen.getAllByText(/••••••/)).toHaveLength(5);
  });

  it("create_account_modal_supports_multi_currency_expense_prefix_chips_and_inline_error", async () => {
    const user = userEvent.setup();
    vi.spyOn(commands, "listAccounts").mockResolvedValue({
      status: "ok",
      data: SAMPLE_ACCOUNTS,
    });

    const createAccountSpy = vi.spyOn(commands, "createAccount").mockResolvedValue({
      status: "error",
      error: {
        code: "DuplicateAccountPath",
        details: { path: "Expenses:Business:Cloud" },
      },
    });

    renderAccountsPage();

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "+ New Account" })).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "+ New Account" }));

    const dialog = screen.getByRole("dialog");
    await user.click(within(dialog).getByRole("radio", { name: "Expenses" }));

    const prefixChip = within(dialog).getByRole("button", { name: "Expenses:Business" });
    await user.click(prefixChip);

    const pathInput = within(dialog).getByLabelText(/account path/i);
    expect((pathInput as HTMLInputElement).value).toBe("Expenses:Business:");
    await user.type(pathInput, "Cloud");

    const multiBtn = within(dialog).getByRole("button", { name: "Multi-currency (Default)" });
    expect(multiBtn).toHaveAttribute("aria-pressed", "true");
    expect(within(dialog).queryByLabelText("Cash equivalent")).not.toBeInTheDocument();

    await user.click(within(dialog).getByRole("button", { name: "Create Account" }));

    await waitFor(() => {
      expect(createAccountSpy).toHaveBeenCalledWith({
        path: "Expenses:Business:Cloud",
        currencyCode: null,
        description: "",
        openingBalanceExpression: null,
        openingBalanceDate: null,
        openingBalanceCurrency: null,
        isPlaceholder: false,
        cashFlowActivity: null,
        isCashEquivalent: null,
      });
    });

    expect(
      within(dialog).getByText(
        'Account path "Expenses:Business:Cloud" already exists in this vault.',
      ),
    ).toBeInTheDocument();
  });

  it("disables_rename_and_archive_for_system_fx_accounts_in_inspector", async () => {
    const user = userEvent.setup();
    vi.spyOn(commands, "listAccounts").mockImplementation(async (filter) => ({
      status: "ok",
      data: filter.includeSystem ? [...SAMPLE_ACCOUNTS, SYSTEM_FX_ACCOUNT] : SAMPLE_ACCOUNTS,
    }));
    vi.spyOn(commands, "getAccountDetail").mockResolvedValue({
      status: "ok",
      data: {
        account: SYSTEM_FX_ACCOUNT,
        recentPostings: [],
      },
    });

    const { container } = renderAccountsPage();

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Show FX Clearing" })).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "Show FX Clearing" }));
    await waitFor(() => {
      expect(container.querySelector('[aria-label="Trading:FX:USD"]')).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "Edit account Trading:FX:USD" }));

    const drawer = await screen.findByRole("dialog");
    expect(within(drawer).getByText("System Locked")).toBeInTheDocument();
    expect(within(drawer).getByLabelText(/account path/i)).toBeDisabled();
    expect(within(drawer).getByRole("button", { name: "Save Changes" })).toBeDisabled();
    expect(within(drawer).getByRole("button", { name: "Archive Account" })).toBeDisabled();
    expect(within(drawer).getByRole("button", { name: "Delete Account" })).toBeDisabled();
  });

  it("sorts_rows_when_clicking_account_path_and_balance_column_headers", async () => {
    const user = userEvent.setup();
    const unconvertibleEuroAccount: AccountListItem_Serialize = {
      id: "acc-eur-unconverted",
      path: "Assets:Bank:EuroVault",
      accountType: "Asset",
      currencyCode: "EUR",
      description: "Euro account without FX snapshot",
      isSystem: false,
      isPlaceholder: false,
      cashFlowActivity: "Operating",
      isCashEquivalent: true,
      isArchived: false,
      childCount: 0,
      createdAt: "2026-01-04T00:00:00Z",
      balances: [
        {
          currencyCode: "EUR",
          symbol: "€",
          exponent: 2,
          amountMinor: 50_000,
          baseEquivalentMinor: null,
        },
      ],
      rollupBalances: [],
      rollupBaseTotalMinor: null,
      postingCount: 1,
      lastActivityDate: "2026-03-03",
    };

    vi.spyOn(commands, "listAccounts").mockResolvedValue({
      status: "ok",
      data: [...SAMPLE_ACCOUNTS, unconvertibleEuroAccount],
    });

    const { container } = renderAccountsPage();

    await waitFor(() => {
      expect(container.querySelector('[aria-label="Assets:Bank:BCA"]')).toBeInTheDocument();
    });

    const getRenderedPathsInOrder = () =>
      Array.from(container.querySelectorAll("tbody tr")).map(
        (row) => row.querySelector("[role='note']")?.getAttribute("aria-label") ?? "",
      );

    const pathHeader = screen.getByRole("columnheader", { name: /account path/i });
    const balanceHeader = screen.getByRole("columnheader", { name: /balance/i });

    expect(pathHeader).toHaveAttribute("aria-sort", "ascending");
    expect(balanceHeader).toHaveAttribute("aria-sort", "none");
    expect(getRenderedPathsInOrder()).toEqual([
      "Assets:Bank:BCA",
      "Assets:Bank:EuroVault",
      "Assets:Bank:Wise:USD",
      "Expenses:Business:Cloud",
    ]);

    await user.click(within(pathHeader).getByRole("button"));
    expect(pathHeader).toHaveAttribute("aria-sort", "descending");
    expect(getRenderedPathsInOrder()).toEqual([
      "Expenses:Business:Cloud",
      "Assets:Bank:Wise:USD",
      "Assets:Bank:EuroVault",
      "Assets:Bank:BCA",
    ]);

    await user.click(within(balanceHeader).getByRole("button"));
    expect(balanceHeader).toHaveAttribute("aria-sort", "descending");
    expect(pathHeader).toHaveAttribute("aria-sort", "none");
    expect(getRenderedPathsInOrder()).toEqual([
      "Assets:Bank:EuroVault",
      "Assets:Bank:Wise:USD",
      "Assets:Bank:BCA",
      "Expenses:Business:Cloud",
    ]);

    await user.click(within(balanceHeader).getByRole("button"));
    expect(balanceHeader).toHaveAttribute("aria-sort", "ascending");
    expect(getRenderedPathsInOrder()).toEqual([
      "Expenses:Business:Cloud",
      "Assets:Bank:BCA",
      "Assets:Bank:Wise:USD",
      "Assets:Bank:EuroVault",
    ]);

    const eurKey = computeSortableBalanceValue(unconvertibleEuroAccount.balances, "IDR");
    const jpySmallKey = computeSortableBalanceValue(
      [
        {
          currencyCode: "JPY",
          symbol: "¥",
          exponent: 0,
          amountMinor: 200,
          baseEquivalentMinor: null,
        },
      ],
      "IDR",
    );
    expect(compareBalanceSortValues(jpySmallKey, eurKey)).toBeLessThan(0);
  });

  it("preserves_inspector_edits_and_error_during_background_refetch", async () => {
    const user = userEvent.setup();
    let currentAccounts = SAMPLE_ACCOUNTS;
    const listAccountsSpy = vi.spyOn(commands, "listAccounts").mockImplementation(async () => ({
      status: "ok",
      data: currentAccounts,
    }));

    const { container } = renderAccountsPage();

    await waitFor(() => {
      expect(container.querySelector('[aria-label="Assets:Bank:BCA"]')).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "Edit account Assets:Bank:BCA" }));

    const drawer = await screen.findByRole("dialog");
    const pathInput = within(drawer).getByLabelText(/account path/i);

    await user.clear(pathInput);
    await user.type(pathInput, "Expenses:WrongRoot");
    await user.click(within(drawer).getByRole("button", { name: "Save Changes" }));

    expect(within(drawer).getByText('Root segment must remain "Assets".')).toBeInTheDocument();

    currentAccounts = [
      {
        ...(SAMPLE_ACCOUNTS[0] as AccountListItem_Serialize),
        postingCount: 15,
        description: "Server-updated description",
      },
      ...SAMPLE_ACCOUNTS.slice(1),
    ];

    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ACCOUNTS_QUERY_KEY });
    });

    await waitFor(() => {
      expect(listAccountsSpy).toHaveBeenCalledTimes(2);
    });

    expect((pathInput as HTMLInputElement).value).toBe("Expenses:WrongRoot");
    expect(within(drawer).getByText('Root segment must remain "Assets".')).toBeInTheDocument();
  });

  it("opens_register_on_row_click_and_prefills_create_modal_for_subaccount", async () => {
    const user = userEvent.setup();
    vi.spyOn(commands, "listAccounts").mockResolvedValue({
      status: "ok",
      data: SAMPLE_ACCOUNTS,
    });
    const getRegisterSpy = vi.spyOn(commands, "getAccountRegister").mockResolvedValue({
      status: "ok",
      data: {
        account: SAMPLE_ACCOUNTS[0] as AccountListItem_Serialize,
        summaries: [],
        rows: [],
        totalCount: 0,
      },
    });

    useUiStore.setState({ createAccountRequestNonce: 2 });
    const { container } = renderAccountsPage();

    await waitFor(() => {
      expect(container.querySelector('[aria-label="Assets:Bank:BCA"]')).toBeInTheDocument();
    });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Add subaccount under Assets:Bank:BCA" }));

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("heading", { name: "Create Account" })).toBeInTheDocument();
    expect((within(dialog).getByLabelText(/account path/i) as HTMLInputElement).value).toBe(
      "Assets:Bank:BCA:",
    );
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    await user.click(container.querySelector('[aria-label="Assets:Bank:BCA"]') as HTMLElement);
    await waitFor(() => {
      expect(getRegisterSpy).toHaveBeenCalledWith("acc-bca", expect.any(Object));
    });
    expect(useUiStore.getState().activeAccountRegisterId).toBe("acc-bca");
  });

  it("enables_delete_for_unused_accounts_and_disables_for_accounts_with_postings", async () => {
    const user = userEvent.setup();
    const unusedAccount: AccountListItem_Serialize = {
      id: "acc-unused",
      path: "Assets:Cash:Petty",
      accountType: "Asset",
      currencyCode: "IDR",
      description: "Unused cash drawer",
      isSystem: false,
      isPlaceholder: false,
      cashFlowActivity: "Operating",
      isCashEquivalent: true,
      isArchived: false,
      childCount: 0,
      createdAt: "2026-03-01T00:00:00Z",
      balances: [],
      rollupBalances: [],
      rollupBaseTotalMinor: null,
      postingCount: 0,
      lastActivityDate: null,
    };

    vi.spyOn(commands, "listAccounts").mockResolvedValue({
      status: "ok",
      data: [...SAMPLE_ACCOUNTS, unusedAccount],
    });
    const deleteSpy = vi
      .spyOn(commands, "deleteAccount")
      .mockResolvedValue({ status: "ok", data: null });

    const { container } = renderAccountsPage();

    await waitFor(() => {
      expect(container.querySelector('[aria-label="Assets:Bank:BCA"]')).toBeInTheDocument();
      expect(container.querySelector('[aria-label="Assets:Cash:Petty"]')).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "Edit account Assets:Bank:BCA" }));
    const bcaDrawer = await screen.findByRole("dialog");
    expect(within(bcaDrawer).getByRole("button", { name: "Delete Account" })).toBeDisabled();

    await user.click(within(bcaDrawer).getByRole("button", { name: /close/i }));
    await user.click(screen.getByRole("button", { name: "Edit account Assets:Cash:Petty" }));
    const unusedDrawer = await screen.findByRole("dialog");
    const deleteBtn = within(unusedDrawer).getByRole("button", { name: "Delete Account" });
    expect(deleteBtn).toBeEnabled();

    await user.click(deleteBtn);
    const confirmDialog = await screen.findByRole("dialog", { name: "Delete Account" });
    expect(
      within(confirmDialog).getByText(/Permanently delete this unused account\?/),
    ).toBeInTheDocument();

    await user.click(within(confirmDialog).getByRole("button", { name: "Confirm Delete" }));

    await waitFor(() => {
      expect(deleteSpy).toHaveBeenCalledWith("acc-unused");
    });
    expect(useUiStore.getState().toasts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          tone: "positive",
          title: "Account deleted",
          description: "Assets:Cash:Petty",
        }),
      ]),
    );
  });

  it("does not open account register when pressing Enter on a child action button", async () => {
    const user = userEvent.setup();
    vi.spyOn(commands, "listAccounts").mockResolvedValue({
      status: "ok",
      data: SAMPLE_ACCOUNTS,
    });
    const { container } = renderAccountsPage();

    await waitFor(() => {
      expect(container.querySelector('[aria-label="Assets:Bank:BCA"]')).toBeInTheDocument();
    });

    const editBtn = screen.getByRole("button", { name: "Edit account Assets:Bank:BCA" });
    editBtn.focus();
    await user.keyboard("{Enter}");

    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(useUiStore.getState().activeAccountRegisterId).toBeNull();
  });
});
