import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppShell } from "@/components/shell";
import {
  ACCOUNTS_QUERY_KEY,
  accountDetailQueryKey,
  accountListQueryKey,
} from "@/features/accounts/queryKeys";
import { VaultManagerModal } from "@/features/auth/VaultManagerModal";
import {
  DEFAULT_LEDGER_FILTER,
  LEDGER_QUERY_KEY,
  LedgerPage,
  ledgerEntryQueryKey,
  ledgerPageQueryKey,
  NewEntryModal,
  TAGS_QUERY_KEY,
  tagsQueryKey,
  toLedgerQueryFilter,
} from "@/features/ledger";
import { computeSplitCurrencyDeltas } from "@/features/ledger/splitMath";
import { WorkspaceRouter } from "@/features/workspace/WorkspaceRouter";
import {
  type AccountListItem_Serialize,
  type CurrencyDef,
  commands,
  type LedgerEntryDetail_Serialize,
  type LedgerEntryRow,
  type TagItem,
  type VaultSettings_Serialize,
} from "@/lib/bindings";
import { CURRENCIES_QUERY_KEY, currenciesCatalogQueryKey } from "@/lib/currencies";
import { queryClient } from "@/lib/queryClient";
import { useSessionStore } from "@/stores/sessionStore";
import { useUiStore } from "@/stores/uiStore";

const TEST_CURRENCIES: CurrencyDef[] = [
  { code: "IDR", name: "Indonesian Rupiah", symbol: "Rp", exponent: 0, isCustom: false },
  { code: "USD", name: "US Dollar", symbol: "$", exponent: 2, isCustom: false },
  { code: "EUR", name: "Euro", symbol: "€", exponent: 2, isCustom: false },
];

const TEST_ACCOUNTS: AccountListItem_Serialize[] = [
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
    postingCount: 3,
    lastActivityDate: "2026-03-01",
  },
  {
    id: "acc-wise-usd",
    path: "Assets:Bank:Wise:USD",
    accountType: "Asset",
    currencyCode: "USD",
    description: "Dollar treasury",
    isSystem: false,
    isPlaceholder: false,
    cashFlowActivity: "Operating",
    isCashEquivalent: true,
    isArchived: false,
    childCount: 0,
    createdAt: "2026-01-01T00:00:00Z",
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
    postingCount: 2,
    lastActivityDate: "2026-03-04",
  },
  {
    id: "acc-expense-cloud",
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
    createdAt: "2026-01-02T00:00:00Z",
    balances: [],
    rollupBalances: [],
    rollupBaseTotalMinor: null,
    postingCount: 1,
    lastActivityDate: "2026-03-02",
  },
  {
    id: "acc-income-client",
    path: "Income:Consulting",
    accountType: "Income",
    currencyCode: null,
    description: "Client retainer income",
    isSystem: false,
    isPlaceholder: false,
    cashFlowActivity: "Operating",
    isCashEquivalent: false,
    isArchived: false,
    childCount: 0,
    createdAt: "2026-01-02T00:00:00Z",
    balances: [],
    rollupBalances: [],
    rollupBaseTotalMinor: null,
    postingCount: 1,
    lastActivityDate: "2026-03-01",
  },
];

const TEST_TAGS: TagItem[] = [
  { id: "tag-infra", name: "infra", colorToken: "accent" },
  { id: "tag-fx", name: "fx", colorToken: "info" },
];

const DEFAULT_SETTINGS: VaultSettings_Serialize = {
  baseCurrency: "IDR",
  fiscalYearStartMonth: 1,
  accountingPolicy: "FlexiblePersonal",
  dateFormat: "YYYY-MM-DD",
  defaultEntryMode: "Quick",
  timeoutSeconds: 900,
  lockOnMinimize: false,
  lockOnSuspend: false,
  density: "Compact",
  animationLevel: "Full",
  privacyModeDefault: false,
  lockBeforeDate: null,
};

const FX_ENTRY_ROW: LedgerEntryRow = {
  id: "entry-fx-1",
  entryDate: "2026-03-05",
  description: "USD Treasury Funding",
  payee: "Wise Transfer",
  status: "Posted",
  entryMode: "Quick",
  accountPaths: ["Assets:Bank:Wise:USD", "Assets:Bank:BCA"],
  tags: [TEST_TAGS[1] as TagItem],
  primaryCurrency: "USD",
  primarySymbol: "$",
  primaryExponent: 2,
  primaryAmountMinor: -10_000,
  isMultiCurrency: true,
  hasClearedPostings: false,
  hasReconciledPostings: false,
  postingIds: ["p-1", "p-2", "p-3", "p-4"],
};

const FX_ENTRY_DETAIL: LedgerEntryDetail_Serialize = {
  id: "entry-fx-1",
  entryDate: "2026-03-05",
  description: "USD Treasury Funding",
  payee: "Wise Transfer",
  status: "Posted",
  entryMode: "Quick",
  referenceNo: "FX-2026-009",
  reversalOfId: null,
  reversedById: null,
  createdAt: "2026-03-05T10:00:00Z",
  updatedAt: "2026-03-05T10:00:00Z",
  tags: [TEST_TAGS[1] as TagItem],
  postings: [
    {
      id: "p-1",
      accountId: "acc-wise-usd",
      accountPath: "Assets:Bank:Wise:USD",
      accountType: "Asset",
      isSystemAccount: false,
      currencyCode: "USD",
      symbol: "$",
      exponent: 2,
      amountMinor: -10_000,
      memo: "Outflow",
      reconcileState: "Uncleared",
      fxRate: {
        id: "fx-1",
        fromCurrency: "USD",
        toCurrency: "IDR",
        rateDecimal: "16000",
        rateType: "Executed",
        observedAt: "2026-03-05",
      },
      sortOrder: 0,
    },
    {
      id: "p-2",
      accountId: "acc-fx-usd",
      accountPath: "Trading:FX:USD",
      accountType: "Trading",
      isSystemAccount: true,
      currencyCode: "USD",
      symbol: "$",
      exponent: 2,
      amountMinor: 10_000,
      memo: "",
      reconcileState: "Uncleared",
      fxRate: {
        id: "fx-1",
        fromCurrency: "USD",
        toCurrency: "IDR",
        rateDecimal: "16000",
        rateType: "Executed",
        observedAt: "2026-03-05",
      },
      sortOrder: 1,
    },
    {
      id: "p-3",
      accountId: "acc-fx-idr",
      accountPath: "Trading:FX:IDR",
      accountType: "Trading",
      isSystemAccount: true,
      currencyCode: "IDR",
      symbol: "Rp",
      exponent: 0,
      amountMinor: -1_600_000,
      memo: "",
      reconcileState: "Uncleared",
      fxRate: {
        id: "fx-1",
        fromCurrency: "USD",
        toCurrency: "IDR",
        rateDecimal: "16000",
        rateType: "Executed",
        observedAt: "2026-03-05",
      },
      sortOrder: 2,
    },
    {
      id: "p-4",
      accountId: "acc-bca",
      accountPath: "Assets:Bank:BCA",
      accountType: "Asset",
      isSystemAccount: false,
      currencyCode: "IDR",
      symbol: "Rp",
      exponent: 0,
      amountMinor: 1_600_000,
      memo: "Inflow",
      reconcileState: "Cleared",
      fxRate: {
        id: "fx-1",
        fromCurrency: "USD",
        toCurrency: "IDR",
        rateDecimal: "16000",
        rateType: "Executed",
        observedAt: "2026-03-05",
      },
      sortOrder: 3,
    },
  ],
};

function renderLedgerPage() {
  return render(
    <QueryClientProvider client={queryClient}>
      <LedgerPage />
      <NewEntryModal />
    </QueryClientProvider>,
  );
}

function InitialEntryHarness({
  initialId,
  onConsumed,
}: {
  initialId: string | null;
  onConsumed: () => void;
}) {
  const [pendingId, setPendingId] = useState<string | null>(initialId);
  return (
    <LedgerPage
      initialEntryId={pendingId}
      onInitialEntryConsumed={() => {
        onConsumed();
        setPendingId(null);
      }}
    />
  );
}

describe("LedgerPage Virtualized Workbench", () => {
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
        accountCount: 4,
        settings: DEFAULT_SETTINGS,
      },
      vaults: [],
      activeVaultId: "vault-1",
      warningSeconds: null,
      lockReason: null,
    });

    useUiStore.setState({
      activeRoute: "ledger",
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
    vi.spyOn(commands, "listAccounts").mockResolvedValue({
      status: "ok",
      data: TEST_ACCOUNTS,
    });
    vi.spyOn(commands, "listTags").mockResolvedValue({
      status: "ok",
      data: TEST_TAGS,
    });
    vi.spyOn(commands, "getSettings").mockResolvedValue({
      status: "ok",
      data: DEFAULT_SETTINGS,
    });
    vi.spyOn(commands, "queryEntries").mockResolvedValue({
      status: "ok",
      data: {
        items: [FX_ENTRY_ROW],
        totalCount: 1,
        booksBalanced: true,
      },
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

  it("quick_input_bar_posts_expense_evaluates_math_and_shows_fx_strip", async () => {
    const user = userEvent.setup();
    const evalSpy = vi.spyOn(commands, "evaluateAmountExpression").mockResolvedValue({
      status: "ok",
      data: {
        formatted: "57500",
        amountMinor: 57_500,
      },
    });
    const createQuickSpy = vi.spyOn(commands, "createQuickEntry").mockResolvedValue({
      status: "ok",
      data: FX_ENTRY_DETAIL,
    });

    renderLedgerPage();

    act(() => {
      useUiStore.getState().requestQuickEntry();
    });

    const dialog = await screen.findByRole("dialog");
    await waitFor(() => {
      expect(within(dialog).getByRole("button", { name: "From account" })).toBeInTheDocument();
    });

    await user.click(within(dialog).getByRole("button", { name: "From account" }));
    await user.click(screen.getByRole("option", { name: /Assets.*Bank.*BCA/i }));

    await user.click(within(dialog).getByRole("button", { name: "To account" }));
    await user.click(screen.getByRole("option", { name: /Expenses.*Business.*Cloud/i }));

    const dateInput = within(dialog).getByLabelText(/^Date/i) as HTMLInputElement;
    const expectedDate = dateInput.value;
    expect(expectedDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    await user.type(within(dialog).getByLabelText(/^Payee/i), "DigitalOcean");
    await user.type(within(dialog).getByLabelText(/^Description/i), "Droplet cluster");
    await user.type(within(dialog).getByLabelText(/^Amount/i), "45000 + 12500");

    await waitFor(() => {
      expect(evalSpy).toHaveBeenCalledWith("45000 + 12500", 0);
    });
    expect(await within(dialog).findByText(/=\s*Rp 57,500/)).toBeInTheDocument();

    await user.click(within(dialog).getByRole("checkbox", { name: /Keep open after posting/i }));
    await user.click(within(dialog).getByRole("button", { name: /Post/i }));

    await waitFor(() => {
      expect(createQuickSpy).toHaveBeenCalledTimes(1);
    });

    expect(createQuickSpy).toHaveBeenCalledWith({
      kind: "Expense",
      entryDate: expectedDate,
      description: "Droplet cluster",
      payee: "DigitalOcean",
      fromAccountId: "acc-bca",
      toAccountId: "acc-expense-cloud",
      amountExpression: "45000 + 12500",
      currencyCode: null,
      targetAmountExpression: null,
      fxRateDecimal: null,
      tags: [],
      saveAsDraft: false,
      referenceNo: null,
      idempotencyKey: null,
    });

    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect((within(dialog).getByLabelText(/^Payee/i) as HTMLInputElement).value).toBe("");

    await user.click(within(dialog).getByRole("button", { name: "Transfer" }));

    await user.click(within(dialog).getByRole("button", { name: "From account" }));
    await user.click(screen.getByRole("option", { name: /Assets.*Bank.*Wise.*USD/i }));

    await user.click(within(dialog).getByRole("button", { name: "To account" }));
    await user.click(screen.getByRole("option", { name: /Assets.*Bank.*BCA/i }));

    expect(await within(dialog).findByText("FX Clearing: USD → IDR")).toBeInTheDocument();
    expect(within(dialog).getByLabelText(/Target Amount \(IDR\)/i)).toBeInTheDocument();
    expect(within(dialog).getByLabelText(/FX Rate \(1 USD = \? IDR\)/i)).toBeInTheDocument();
  });

  it("split_journal_mode_blocks_unbalanced_and_posts_when_zero_sum", async () => {
    const user = userEvent.setup();
    const createSplitSpy = vi.spyOn(commands, "createSplitEntry").mockResolvedValue({
      status: "ok",
      data: FX_ENTRY_DETAIL,
    });

    const ccyMap = new Map(TEST_CURRENCIES.map((c) => [c.code, c]));
    const unbalanced = computeSplitCurrencyDeltas(
      [
        { currencyCode: "USD", debitText: "100.25", creditText: "" },
        { currencyCode: "USD", debitText: "", creditText: "40.10" },
      ],
      ccyMap,
    );
    expect(unbalanced.allBalanced).toBe(false);
    expect(unbalanced.deltas[0]?.deltaMinor).toBe(6015n);

    renderLedgerPage();

    act(() => {
      useUiStore.getState().requestQuickEntry();
    });
    const dialog = await screen.findByRole("dialog");

    await user.keyboard("{Shift>}J{/Shift}");

    const postButton = await within(dialog).findByRole("button", { name: "Post Entry" });
    expect(postButton).toBeDisabled();

    const dateInput = within(dialog).getByLabelText(/^Date/i) as HTMLInputElement;
    const expectedDate = dateInput.value;

    await user.type(within(dialog).getByLabelText(/^Payee/i), "Cloud Provider");
    await user.type(within(dialog).getByLabelText(/^Description/i), "Multi-line cloud split");

    await user.click(within(dialog).getByRole("button", { name: "Line 1 account" }));
    await user.click(screen.getByRole("option", { name: /Expenses.*Business.*Cloud/i }));

    await user.click(within(dialog).getByRole("button", { name: "Line 1 currency" }));
    await user.click(screen.getByRole("option", { name: /USD.*US Dollar/i }));

    await user.type(within(dialog).getByLabelText("Line 1 debit"), "100.00");

    await user.click(within(dialog).getByRole("button", { name: "Line 2 account" }));
    await user.click(screen.getByRole("option", { name: /Assets.*Bank.*Wise.*USD/i }));

    const line2Credit = within(dialog).getByLabelText("Line 2 credit");
    await user.type(line2Credit, "40.00");

    expect(within(dialog).getByText(/USD Δ \+/)).toBeInTheDocument();
    expect(postButton).toBeDisabled();

    await user.clear(line2Credit);
    await user.type(line2Credit, "100.00");

    expect(await within(dialog).findByText(/USD Δ 0\.00 ✓/)).toBeInTheDocument();
    expect(postButton).toBeEnabled();

    await user.click(postButton);

    await waitFor(() => {
      expect(createSplitSpy).toHaveBeenCalledTimes(1);
    });

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    expect(createSplitSpy).toHaveBeenCalledWith({
      entryDate: expectedDate,
      description: "Multi-line cloud split",
      payee: "Cloud Provider",
      lines: [
        {
          accountId: "acc-expense-cloud",
          currencyCode: "USD",
          debitExpression: "100.00",
          creditExpression: null,
          memo: "",
        },
        {
          accountId: "acc-wise-usd",
          currencyCode: "USD",
          debitExpression: null,
          creditExpression: "100.00",
          memo: "",
        },
      ],
      tags: [],
      saveAsDraft: false,
      referenceNo: null,
      idempotencyKey: null,
    });
  });

  it("entry_inspector_displays_fx_postings_and_executes_storno_reversal", async () => {
    const user = userEvent.setup();
    const getEntrySpy = vi.spyOn(commands, "getEntry").mockResolvedValue({
      status: "ok",
      data: FX_ENTRY_DETAIL,
    });
    const reverseSpy = vi.spyOn(commands, "reverseEntry").mockResolvedValue({
      status: "ok",
      data: {
        ...FX_ENTRY_DETAIL,
        id: "entry-rev-1",
        description: "Reversal of: USD Treasury Funding",
        reversalOfId: "entry-fx-1",
        reversedById: null,
      },
    });

    renderLedgerPage();

    await waitFor(() => {
      expect(screen.getByText("USD Treasury Funding")).toBeInTheDocument();
    });

    await user.click(screen.getByText("USD Treasury Funding"));

    await waitFor(() => {
      expect(getEntrySpy).toHaveBeenCalledWith("entry-fx-1");
    });

    const drawer = await screen.findByRole("dialog");
    expect(within(drawer).getAllByText("FX CLEARING")).toHaveLength(2);
    expect(within(drawer).getByText("1 USD = 16000 IDR (Executed)")).toBeInTheDocument();

    await user.click(within(drawer).getByRole("button", { name: /Reverse \(Storno\)/i }));

    const dialog = await screen.findByRole("dialog");
    const reversalDateInput = within(dialog).getByLabelText(/Reversal Date/i) as HTMLInputElement;
    const expectedReversalDate = reversalDateInput.value;

    const descInput = within(dialog).getByLabelText(/Description/i);
    await user.type(descInput, "Mistaken FX booking");

    await user.click(within(dialog).getByRole("button", { name: /Confirm Reversal/i }));

    await waitFor(() => {
      expect(reverseSpy).toHaveBeenCalledWith({
        entryId: "entry-fx-1",
        reversalDate: expectedReversalDate,
        description: "Mistaken FX booking",
      });
    });
  });

  it("strict_audit_disables_direct_edit_delete_and_privacy_mode_masks_amounts", async () => {
    const user = userEvent.setup();
    vi.spyOn(commands, "getSettings").mockResolvedValue({
      status: "ok",
      data: {
        ...DEFAULT_SETTINGS,
        accountingPolicy: "StrictAudit",
      },
    });
    vi.spyOn(commands, "getEntry").mockResolvedValue({
      status: "ok",
      data: FX_ENTRY_DETAIL,
    });

    act(() => {
      useUiStore.getState().setPrivacyMode(true);
    });

    renderLedgerPage();

    await waitFor(() => {
      expect(screen.getByText("USD Treasury Funding")).toBeInTheDocument();
    });

    expect(screen.queryByText("-$100.00")).not.toBeInTheDocument();
    expect(screen.getAllByText("••••••").length).toBeGreaterThanOrEqual(1);

    await user.click(screen.getByText("USD Treasury Funding"));

    const drawer = await screen.findByRole("dialog");

    expect(within(drawer).getByText("Strict Audit: use Storno Reversal")).toBeInTheDocument();
    expect(within(drawer).getByRole("button", { name: "Edit" })).toBeDisabled();
    expect(within(drawer).getByRole("button", { name: "Delete" })).toBeDisabled();
    expect(within(drawer).getByRole("button", { name: /Reverse \(Storno\)/i })).toBeEnabled();

    expect(within(drawer).queryByText("$100.00")).not.toBeInTheDocument();
    expect(within(drawer).queryByText("Rp 1,600,000")).not.toBeInTheDocument();
    expect(within(drawer).getAllByText("••••••").length).toBeGreaterThanOrEqual(4);
  });

  it("split_math_enforces_exact_bigint_scaling_across_edge_cases", () => {
    const ccyMap = new Map(TEST_CURRENCIES.map((c) => [c.code, c]));

    const multiBalanced = computeSplitCurrencyDeltas(
      [
        { currencyCode: "USD", debitText: "900719925474099.99", creditText: "" },
        { currencyCode: "USD", debitText: "", creditText: "900719925474099.99" },
        { currencyCode: "IDR", debitText: "1600000", creditText: "" },
        { currencyCode: "IDR", debitText: "", creditText: "1600000" },
      ],
      ccyMap,
    );
    expect(multiBalanced.hasParseError).toBe(false);
    expect(multiBalanced.allBalanced).toBe(true);
    expect(multiBalanced.deltas).toHaveLength(2);
    expect(multiBalanced.deltas[0]?.deltaMinor).toBe(0n);
    expect(multiBalanced.deltas[1]?.deltaMinor).toBe(0n);

    const excessPrecision = computeSplitCurrencyDeltas(
      [
        { currencyCode: "USD", debitText: "10.123", creditText: "" },
        { currencyCode: "USD", debitText: "", creditText: "10.123" },
      ],
      ccyMap,
    );
    expect(excessPrecision.hasParseError).toBe(true);
    expect(excessPrecision.allBalanced).toBe(false);

    const bothSides = computeSplitCurrencyDeltas(
      [{ currencyCode: "USD", debitText: "10.00", creditText: "10.00" }],
      ccyMap,
    );
    expect(bothSides.hasParseError).toBe(true);
    expect(bothSides.allBalanced).toBe(false);

    const zeroAmount = computeSplitCurrencyDeltas(
      [{ currencyCode: "USD", debitText: "0.00", creditText: "" }],
      ccyMap,
    );
    expect(zeroAmount.hasParseError).toBe(true);
    expect(zeroAmount.allBalanced).toBe(false);
  });

  it("filter_bar_and_bulk_clearing_update_query_and_postings", async () => {
    const user = userEvent.setup();
    const querySpy = vi.spyOn(commands, "queryEntries").mockResolvedValue({
      status: "ok",
      data: {
        items: [FX_ENTRY_ROW],
        totalCount: 1,
        booksBalanced: true,
      },
    });
    const reconcileSpy = vi
      .spyOn(commands, "updatePostingReconcileState")
      .mockResolvedValue({ status: "ok", data: ["acc-wise-usd", "acc-bca"] });

    renderLedgerPage();

    await waitFor(() => {
      expect(screen.getByText("USD Treasury Funding")).toBeInTheDocument();
    });

    await user.type(screen.getByLabelText("Search ledger entries"), "Treasury");
    await waitFor(() => {
      expect(querySpy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          search: "Treasury",
          offset: 0,
        }),
      );
    });

    expect(screen.getByText("1 active")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Reset" }));
    await waitFor(() => {
      expect(screen.queryByText("1 active")).not.toBeInTheDocument();
    });
    expect((screen.getByLabelText("Search ledger entries") as HTMLInputElement).value).toBe("");

    const rowCheckbox = screen.getByRole("checkbox", {
      name: /Select entry USD Treasury Funding/i,
    });
    await user.click(rowCheckbox);

    const bulkBar = await screen.findByRole("region", { name: "Bulk ledger actions" });
    expect(within(bulkBar).getByText("1 selected")).toBeInTheDocument();

    await user.click(within(bulkBar).getByRole("button", { name: "Mark Cleared" }));

    await waitFor(() => {
      expect(reconcileSpy).toHaveBeenCalledWith(["p-1", "p-2", "p-3", "p-4"], "Cleared");
    });
  });

  it("flexible_personal_supports_edit_delete_duplicate_and_post_draft", async () => {
    const user = userEvent.setup();
    const draftDetail: LedgerEntryDetail_Serialize = {
      id: "entry-draft-1",
      entryDate: "2026-03-06",
      description: "Pending Cloud Invoice",
      payee: "Hetzner",
      status: "Draft",
      entryMode: "Quick",
      referenceNo: "INV-99",
      reversalOfId: null,
      reversedById: null,
      createdAt: "2026-03-06T08:00:00Z",
      updatedAt: "2026-03-06T08:00:00Z",
      tags: [TEST_TAGS[0] as TagItem],
      postings: [
        {
          id: "pd-1",
          accountId: "acc-wise-usd",
          accountPath: "Assets:Bank:Wise:USD",
          accountType: "Asset",
          isSystemAccount: false,
          currencyCode: "USD",
          symbol: "$",
          exponent: 2,
          amountMinor: -5_000,
          memo: "Server bill",
          reconcileState: "Uncleared",
          fxRate: null,
          sortOrder: 0,
        },
        {
          id: "pd-2",
          accountId: "acc-expense-cloud",
          accountPath: "Expenses:Business:Cloud",
          accountType: "Expense",
          isSystemAccount: false,
          currencyCode: "USD",
          symbol: "$",
          exponent: 2,
          amountMinor: 5_000,
          memo: "Server bill",
          reconcileState: "Uncleared",
          fxRate: null,
          sortOrder: 1,
        },
      ],
    };

    const draftRow: LedgerEntryRow = {
      id: "entry-draft-1",
      entryDate: "2026-03-06",
      description: "Pending Cloud Invoice",
      payee: "Hetzner",
      status: "Draft",
      entryMode: "Quick",
      accountPaths: ["Assets:Bank:Wise:USD", "Expenses:Business:Cloud"],
      tags: [TEST_TAGS[0] as TagItem],
      primaryCurrency: "USD",
      primarySymbol: "$",
      primaryExponent: 2,
      primaryAmountMinor: -5_000,
      isMultiCurrency: false,
      hasClearedPostings: false,
      hasReconciledPostings: false,
      postingIds: ["pd-1", "pd-2"],
    };

    vi.spyOn(commands, "queryEntries").mockResolvedValue({
      status: "ok",
      data: {
        items: [draftRow],
        totalCount: 1,
        booksBalanced: true,
      },
    });
    vi.spyOn(commands, "getEntry").mockResolvedValue({
      status: "ok",
      data: draftDetail,
    });
    const postDraftSpy = vi.spyOn(commands, "postDraftEntry").mockResolvedValue({
      status: "ok",
      data: { ...draftDetail, status: "Posted" },
    });
    const updateEntrySpy = vi.spyOn(commands, "updateEntry").mockResolvedValue({
      status: "ok",
      data: { ...draftDetail, description: "Pending Cloud Invoice Updated" },
    });
    const deleteEntrySpy = vi.spyOn(commands, "deleteEntry").mockResolvedValue({
      status: "ok",
      data: ["acc-wise-usd", "acc-expense-cloud"],
    });

    renderLedgerPage();

    await waitFor(() => {
      expect(screen.getByText("Pending Cloud Invoice")).toBeInTheDocument();
    });

    await user.click(screen.getByText("Pending Cloud Invoice"));

    const drawer = await screen.findByRole("dialog");
    await user.click(within(drawer).getByRole("button", { name: "Post Draft" }));
    await waitFor(() => {
      expect(postDraftSpy).toHaveBeenCalledWith("entry-draft-1");
    });

    await user.click(within(drawer).getByRole("button", { name: "Edit" }));
    const editDialog = await screen.findByRole("dialog");
    expect(within(editDialog).getByText("Edit Journal Entry")).toBeInTheDocument();
    const descField = await within(editDialog).findByLabelText(/^Description$/i);
    await user.clear(descField);
    await user.type(descField, "Pending Cloud Invoice Updated");
    await user.click(within(editDialog).getByRole("button", { name: "Save Changes" }));

    await waitFor(() => {
      expect(updateEntrySpy).toHaveBeenCalledWith(
        expect.objectContaining({
          id: "entry-draft-1",
          description: "Pending Cloud Invoice Updated",
          referenceNo: "INV-99",
          tags: ["infra"],
        }),
      );
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    const table = screen.getByRole("table");
    await user.click(within(table).getByText("Pending Cloud Invoice"));
    const reopenedDrawer = await screen.findByRole("dialog");
    await user.click(within(reopenedDrawer).getByRole("button", { name: "Duplicate" }));
    const duplicateDialog = await screen.findByRole("dialog");
    await waitFor(() => {
      expect((within(duplicateDialog).getByLabelText(/^Payee/i) as HTMLInputElement).value).toBe(
        "Hetzner",
      );
      expect((within(duplicateDialog).getByLabelText(/^Amount/i) as HTMLInputElement).value).toBe(
        "50.00",
      );
    });
    await user.click(within(duplicateDialog).getByRole("button", { name: "Close dialog" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    await user.click(within(table).getByText("Pending Cloud Invoice"));
    const drawerForDelete = await screen.findByRole("dialog");
    await user.click(within(drawerForDelete).getByRole("button", { name: "Delete" }));
    await user.click(within(drawerForDelete).getByRole("button", { name: "Confirm Delete" }));

    await waitFor(() => {
      expect(deleteEntrySpy).toHaveBeenCalledWith("entry-draft-1");
    });
  });

  it("quick_input_income_multi_currency_allows_currency_override_and_draft_save", async () => {
    const user = userEvent.setup();
    const createQuickSpy = vi.spyOn(commands, "createQuickEntry").mockResolvedValue({
      status: "ok",
      data: FX_ENTRY_DETAIL,
    });

    renderLedgerPage();

    act(() => {
      useUiStore.getState().requestQuickEntry();
    });
    const dialog = await screen.findByRole("dialog");

    await waitFor(() => {
      expect(within(dialog).getByRole("button", { name: "Income" })).toBeInTheDocument();
    });

    await user.click(within(dialog).getByRole("button", { name: "Income" }));

    await user.click(within(dialog).getByRole("button", { name: "From account" }));
    await user.click(screen.getByRole("option", { name: /Income.*Consulting/i }));

    await user.click(within(dialog).getByRole("button", { name: "To account" }));
    await user.click(screen.getByRole("option", { name: /Assets.*Bank.*BCA/i }));

    const currencyCombo = within(dialog).getByRole("button", { name: "Source currency" });
    expect(currencyCombo).toBeEnabled();
    await user.click(currencyCombo);
    await user.click(screen.getByRole("option", { name: /EUR.*Euro/i }));

    expect(await within(dialog).findByText("FX Clearing: EUR → IDR")).toBeInTheDocument();

    await user.type(within(dialog).getByLabelText(/^Amount/i), "100.00");
    await user.type(within(dialog).getByLabelText(/FX Rate \(1 EUR = \? IDR\)/i), "17500");

    await user.click(within(dialog).getByRole("button", { name: "Save Draft" }));

    await waitFor(() => {
      expect(createQuickSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: "Income",
          fromAccountId: "acc-income-client",
          toAccountId: "acc-bca",
          amountExpression: "100.00",
          currencyCode: "EUR",
          targetAmountExpression: null,
          fxRateDecimal: "17500",
          saveAsDraft: true,
        }),
      );
    });
  });

  it("split_composer_resets_fields_and_fx_lines_after_cancel_edit_and_save_changes", async () => {
    const user = userEvent.setup();
    const draftFxEntry = { ...FX_ENTRY_DETAIL, status: "Draft" as const };
    vi.spyOn(commands, "getEntry").mockResolvedValue({
      status: "ok",
      data: draftFxEntry,
    });
    const updateEntrySpy = vi.spyOn(commands, "updateEntry").mockResolvedValue({
      status: "ok",
      data: {
        ...draftFxEntry,
        description: "USD Treasury Funding Revised",
      },
    });

    renderLedgerPage();

    await waitFor(() => {
      expect(screen.getByText("USD Treasury Funding")).toBeInTheDocument();
    });

    await user.click(screen.getByText("USD Treasury Funding"));
    const drawer = await screen.findByRole("dialog");
    await user.click(within(drawer).getByRole("button", { name: "Edit" }));

    const editDialog = await screen.findByRole("dialog");
    expect(within(editDialog).getByText("Edit Journal Entry")).toBeInTheDocument();
    expect(within(editDialog).getByText("SPLIT MODE LOCKED")).toBeInTheDocument();
    expect((within(editDialog).getByLabelText(/^Payee/i) as HTMLInputElement).value).toBe(
      "Wise Transfer",
    );
    expect((within(editDialog).getByLabelText(/^Reference #/i) as HTMLInputElement).value).toBe(
      "FX-2026-009",
    );
    expect(within(editDialog).getByLabelText("Line 4 account")).toBeInTheDocument();

    await user.click(within(editDialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    act(() => {
      useUiStore.getState().requestQuickEntry();
    });
    const freshDialog = await screen.findByRole("dialog");
    await user.click(within(freshDialog).getByRole("button", { name: /Split Journal/i }));

    expect((within(freshDialog).getByLabelText(/^Payee/i) as HTMLInputElement).value).toBe("");
    expect((within(freshDialog).getByLabelText(/^Description/i) as HTMLInputElement).value).toBe(
      "",
    );
    expect((within(freshDialog).getByLabelText(/^Reference #/i) as HTMLInputElement).value).toBe(
      "",
    );
    expect(within(freshDialog).queryByLabelText("Line 3 account")).not.toBeInTheDocument();
    expect(within(freshDialog).queryByLabelText("Line 4 account")).not.toBeInTheDocument();
    expect(within(freshDialog).getByRole("button", { name: "Line 1 account" })).toHaveTextContent(
      "Select account...",
    );

    await user.click(within(freshDialog).getByRole("button", { name: "Close dialog" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    await user.click(screen.getByText("USD Treasury Funding"));
    const reopenedDrawer = await screen.findByRole("dialog");
    await user.click(within(reopenedDrawer).getByRole("button", { name: "Edit" }));

    const secondEditDialog = await screen.findByRole("dialog");
    const descInput = await within(secondEditDialog).findByLabelText(/^Description/i);
    await user.clear(descInput);
    await user.type(descInput, "USD Treasury Funding Revised");
    await user.click(within(secondEditDialog).getByRole("button", { name: "Save Changes" }));

    await waitFor(() => {
      expect(updateEntrySpy).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
  });

  it("ledger_page_consumes_initial_entry_id_and_invokes_callback_once", async () => {
    const onConsumedSpy = vi.fn();
    const getEntrySpy = vi.spyOn(commands, "getEntry").mockResolvedValue({
      status: "ok",
      data: FX_ENTRY_DETAIL,
    });

    const { unmount } = render(
      <QueryClientProvider client={queryClient}>
        <InitialEntryHarness initialId="entry-fx-1" onConsumed={onConsumedSpy} />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(onConsumedSpy).toHaveBeenCalledTimes(1);
      expect(getEntrySpy).toHaveBeenCalledWith("entry-fx-1");
    });

    const drawer = await screen.findByRole("dialog");
    expect(within(drawer).getByText("FX-2026-009")).toBeInTheDocument();

    unmount();
    queryClient.clear();

    getEntrySpy.mockClear();
    vi.spyOn(commands, "getAccountRegister").mockResolvedValue({
      status: "ok",
      data: {
        account: TEST_ACCOUNTS[0] as AccountListItem_Serialize,
        summaries: [
          {
            currencyCode: "IDR",
            symbol: "Rp",
            exponent: 0,
            totalMinor: 1_600_000,
            clearedMinor: 0,
            reconciledMinor: 0,
            unclearedCount: 1,
          },
        ],
        rows: [
          {
            postingId: "p-1",
            entryId: "entry-fx-1",
            entryDate: "2026-03-05",
            description: "USD Treasury Funding",
            payee: "Wise Transfer",
            status: "Posted",
            reconcileState: "Uncleared",
            currencyCode: "IDR",
            symbol: "Rp",
            exponent: 0,
            amountMinor: 1_600_000,
            runningBalanceMinor: 1_600_000,
            memo: "",
            isSplit: false,
            counterAccountPath: "Income:Consulting",
            splits: [],
          },
        ],
        totalCount: 1,
      },
    });

    useUiStore.getState().setActiveRoute("accounts");
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={queryClient}>
        <WorkspaceRouter />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByLabelText("Assets:Bank:BCA")).toBeInTheDocument();
    });
    await user.click(screen.getByLabelText("Assets:Bank:BCA"));

    await waitFor(() => {
      expect(screen.getByText("USD Treasury Funding")).toBeInTheDocument();
    });
    await user.dblClick(screen.getByText("USD Treasury Funding"));

    await waitFor(() => {
      expect(getEntrySpy).toHaveBeenCalledWith("entry-fx-1");
    });

    getEntrySpy.mockClear();
    act(() => {
      useUiStore.getState().closeAccountRegister();
      useUiStore.getState().setActiveRoute("accounts");
      useSessionStore.getState().setUnlocked({
        vaultId: "vault-2",
        vaultName: "Personal Books",
        filePath: "/tmp/personal.finnca",
        baseCurrency: "USD",
        timeoutSeconds: 900,
        accountCount: 2,
        settings: { ...DEFAULT_SETTINGS, baseCurrency: "USD" },
      });
    });

    act(() => {
      useUiStore.getState().setActiveRoute("ledger");
    });

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Ledger" })).toBeInTheDocument();
    });
    expect(getEntrySpy).not.toHaveBeenCalled();
  });

  it("consumes_account_prefix_filter_and_opens_new_entry_modal_in_place_from_non_ledger_route", async () => {
    const user = userEvent.setup();
    const querySpy = vi.spyOn(commands, "queryEntries").mockResolvedValue({
      status: "ok",
      data: {
        items: [FX_ENTRY_ROW],
        totalCount: 1,
        booksBalanced: true,
      },
    });
    const createQuickSpy = vi.spyOn(commands, "createQuickEntry").mockResolvedValue({
      status: "ok",
      data: FX_ENTRY_DETAIL,
    });

    useUiStore.setState({ ledgerAccountPrefixFilter: "Assets:Bank:BCA" });

    const { unmount } = renderLedgerPage();

    await waitFor(() => {
      expect(querySpy).toHaveBeenCalledWith(
        expect.objectContaining({
          accountPathPrefix: "Assets:Bank:BCA",
        }),
      );
    });

    const prefixInput = screen.getByLabelText("Account path prefix") as HTMLInputElement;
    expect(prefixInput.value).toBe("Assets:Bank:BCA");
    expect(useUiStore.getState().ledgerAccountPrefixFilter).toBeNull();

    unmount();
    act(() => {
      useUiStore.getState().setActiveRoute("overview");
    });

    render(
      <QueryClientProvider client={queryClient}>
        <AppShell>
          <div data-testid="overview-stub">Overview Workbench</div>
        </AppShell>
      </QueryClientProvider>,
    );

    expect(screen.getByTestId("overview-stub")).toBeInTheDocument();

    await user.keyboard("n");

    const modal = await screen.findByRole("dialog");
    expect(useUiStore.getState().activeRoute).toBe("overview");
    expect(within(modal).getByText("New Journal Entry")).toBeInTheDocument();

    await user.click(within(modal).getByRole("button", { name: /Split Journal/i }));
    expect(within(modal).getByRole("button", { name: "Post Entry" })).toBeInTheDocument();

    await user.click(within(modal).getByRole("button", { name: "Quick Entry" }));
    expect(within(modal).getByRole("button", { name: "From account" })).toBeInTheDocument();

    await user.click(within(modal).getByRole("button", { name: "From account" }));
    await user.click(screen.getByRole("option", { name: /Assets.*Bank.*BCA/i }));
    await user.click(within(modal).getByRole("button", { name: "To account" }));
    await user.click(screen.getByRole("option", { name: /Expenses.*Business.*Cloud/i }));
    await user.type(within(modal).getByLabelText(/^Amount/i), "15000");

    await user.click(within(modal).getByRole("button", { name: /Post/i }));

    await waitFor(() => {
      expect(createQuickSpy).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(useUiStore.getState().activeRoute).toBe("overview");

    render(
      <QueryClientProvider client={queryClient}>
        <WorkspaceRouter />
      </QueryClientProvider>,
    );

    act(() => {
      useUiStore.getState().requestCreateAccount();
    });

    const createDialog = await screen.findByRole("dialog");
    expect(
      within(createDialog).getByRole("heading", { name: "Create Account" }),
    ).toBeInTheDocument();
    await user.click(within(createDialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    act(() => {
      useUiStore.getState().setActiveRoute("overview");
    });
    act(() => {
      useUiStore.getState().setActiveRoute("accounts");
    });
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Accounts" })).toBeInTheDocument();
    });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("direct_vault_switch_clears_transient_ui_and_isolates_query_keys_by_vault_id", async () => {
    const user = userEvent.setup();
    const defaultFilter = toLedgerQueryFilter(DEFAULT_LEDGER_FILTER, 50, 0);

    expect(accountListQueryKey("vault-1", false, false)).not.toEqual(
      accountListQueryKey("vault-2", false, false),
    );
    expect(accountListQueryKey("vault-1", false, false)[0]).toBe(ACCOUNTS_QUERY_KEY[0]);
    expect(accountDetailQueryKey("vault-1", "acc-1")).not.toEqual(
      accountDetailQueryKey("vault-2", "acc-1"),
    );
    expect(accountDetailQueryKey("vault-1", "acc-1")[0]).toBe(ACCOUNTS_QUERY_KEY[0]);
    expect(ledgerPageQueryKey("vault-1", defaultFilter)).not.toEqual(
      ledgerPageQueryKey("vault-2", defaultFilter),
    );
    expect(ledgerPageQueryKey("vault-1", defaultFilter)[0]).toBe(LEDGER_QUERY_KEY[0]);
    expect(ledgerEntryQueryKey("vault-1", "e-1")).not.toEqual(
      ledgerEntryQueryKey("vault-2", "e-1"),
    );
    expect(ledgerEntryQueryKey("vault-1", "e-1")[0]).toBe(LEDGER_QUERY_KEY[0]);
    expect(tagsQueryKey("vault-1")).not.toEqual(tagsQueryKey("vault-2"));
    expect(tagsQueryKey("vault-1")[0]).toBe(TAGS_QUERY_KEY[0]);
    expect(currenciesCatalogQueryKey("vault-1")).not.toEqual(currenciesCatalogQueryKey("vault-2"));
    expect(currenciesCatalogQueryKey("vault-1")[0]).toBe(CURRENCIES_QUERY_KEY[0]);

    const vaultOneSummary = {
      id: "vault-1",
      name: "Studio Books",
      filePath: "/tmp/studio.finnca",
      createdAt: "2026-01-01T00:00:00Z",
      lastOpenedAt: "2026-03-01T00:00:00Z",
      isActive: true,
      fileExists: true,
    };
    const vaultTwoSummary = {
      id: "vault-2",
      name: "Personal Archive",
      filePath: "/tmp/personal-archive.finnca",
      createdAt: "2026-01-02T00:00:00Z",
      lastOpenedAt: "2026-03-05T00:00:00Z",
      isActive: true,
      fileExists: true,
    };
    const vaultTwoRow: LedgerEntryRow = {
      ...FX_ENTRY_ROW,
      id: "entry-vault-2",
      description: "Vault Two Payroll",
      payee: "Employer",
      isMultiCurrency: false,
    };

    vi.spyOn(commands, "listVaults").mockResolvedValue({
      status: "ok",
      data: [vaultOneSummary, vaultTwoSummary],
    });
    vi.spyOn(commands, "registerExistingVault").mockResolvedValue({
      status: "ok",
      data: {
        vaultId: "vault-2",
        vaultName: "Personal Archive",
        filePath: "/tmp/personal-archive.finnca",
        baseCurrency: "USD",
        timeoutSeconds: 900,
        accountCount: 4,
        settings: { ...DEFAULT_SETTINGS, baseCurrency: "USD" },
      },
    });
    const queryEntriesSpy = vi.spyOn(commands, "queryEntries").mockImplementation(async () => ({
      status: "ok",
      data: {
        items:
          useSessionStore.getState().session?.vaultId === "vault-2"
            ? [vaultTwoRow]
            : [FX_ENTRY_ROW],
        totalCount: 1,
        booksBalanced: true,
      },
    }));

    const vaultOneLedgerKey = ledgerPageQueryKey("vault-1", defaultFilter);
    queryClient.setQueryData(vaultOneLedgerKey, {
      items: [FX_ENTRY_ROW],
      totalCount: 1,
      booksBalanced: true,
    });

    useSessionStore.setState({ vaults: [vaultOneSummary] });
    useUiStore.setState({
      activeRoute: "overview",
      vaultManagerOpen: true,
      ledgerAccountPrefixFilter: "Assets:Bank:BCA",
      entryComposerOpen: true,
      pendingCreateAccount: true,
    });
    useUiStore.getState().pushToast({
      tone: "positive",
      title: "Vault 1 toast",
      description: "Should clear on vault switch",
    });

    render(
      <QueryClientProvider client={queryClient}>
        <WorkspaceRouter />
        <VaultManagerModal />
      </QueryClientProvider>,
    );

    vi.spyOn(commands, "pickOpenFile").mockResolvedValue({
      status: "ok",
      data: "/tmp/personal-archive.finnca",
    });

    await user.click(screen.getByRole("button", { name: "Open Existing .finnca" }));
    await user.click(screen.getByRole("button", { name: /Browse/i }));
    await waitFor(() => {
      expect(screen.getByLabelText(/Vault File Path/i)).toHaveValue("/tmp/personal-archive.finnca");
    });
    const displayNameInput = screen.getByLabelText(/Display Name/i);
    await user.clear(displayNameInput);
    await user.type(displayNameInput, "Personal Archive");
    await user.type(screen.getByLabelText(/Master Password/i), "archive-passphrase-2");
    await user.click(screen.getByRole("button", { name: "Open & Unlock Vault" }));

    await waitFor(() => {
      expect(useSessionStore.getState().session?.vaultId).toBe("vault-2");
    });

    expect(useUiStore.getState().toasts).toHaveLength(0);
    expect(useUiStore.getState().ledgerAccountPrefixFilter).toBeNull();
    expect(useUiStore.getState().entryComposerOpen).toBe(false);
    expect(useUiStore.getState().pendingCreateAccount).toBe(false);
    expect(useUiStore.getState().vaultManagerOpen).toBe(false);
    expect(queryClient.getQueryData(vaultOneLedgerKey)).toBeUndefined();

    act(() => {
      useUiStore.getState().setActiveRoute("ledger");
    });

    await waitFor(() => {
      expect(screen.getByText("Vault Two Payroll")).toBeInTheDocument();
    });
    expect(screen.queryByText("USD Treasury Funding")).not.toBeInTheDocument();
    expect((screen.getByLabelText("Account path prefix") as HTMLInputElement).value).toBe("");

    const cachedKeys = queryClient
      .getQueryCache()
      .getAll()
      .map((query) => query.queryKey);
    expect(cachedKeys.some((key) => key.includes("vault-1"))).toBe(false);
    expect(cachedKeys.some((key) => key[0] === "ledger" && key.includes("vault-2"))).toBe(true);
    expect(cachedKeys.some((key) => key[0] === "accounts" && key.includes("vault-2"))).toBe(true);
    expect(cachedKeys.some((key) => key[0] === "tags" && key.includes("vault-2"))).toBe(true);
    expect(cachedKeys.some((key) => key[0] === "currencies" && key.includes("vault-2"))).toBe(true);

    const callsBeforeInvalidate = queryEntriesSpy.mock.calls.length;
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: LEDGER_QUERY_KEY });
    });
    await waitFor(() => {
      expect(queryEntriesSpy.mock.calls.length).toBeGreaterThan(callsBeforeInvalidate);
    });
  });

  it("clamps_out_of_range_pagination_offset_and_avoids_all_filter_sentinel_collision", async () => {
    const user = userEvent.setup();
    let currentTotal = 51;

    vi.spyOn(commands, "listCurrencies").mockResolvedValue({
      status: "ok",
      data: [
        ...TEST_CURRENCIES,
        { code: "ALL", name: "Albanian Lek", symbol: "L", exponent: 0, isCustom: false },
      ],
    });
    vi.spyOn(commands, "listTags").mockResolvedValue({
      status: "ok",
      data: [...TEST_TAGS, { id: "tag-all", name: "ALL", colorToken: "neutral" }],
    });

    const queryEntriesSpy = vi
      .spyOn(commands, "queryEntries")
      .mockImplementation(async (filter) => {
        if (filter.offset >= currentTotal) {
          return {
            status: "ok",
            data: {
              items: [],
              totalCount: currentTotal,
              booksBalanced: true,
            },
          };
        }
        return {
          status: "ok",
          data: {
            items: [FX_ENTRY_ROW],
            totalCount: currentTotal,
            booksBalanced: true,
          },
        };
      });

    renderLedgerPage();

    await waitFor(() => {
      expect(screen.getByText("Showing 1–1 of 51 entries")).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "Next" }));

    await waitFor(() => {
      expect(screen.getByText("Showing 51–51 of 51 entries")).toBeInTheDocument();
    });

    currentTotal = 50;
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: LEDGER_QUERY_KEY });
    });

    await waitFor(() => {
      expect(screen.getByText("Showing 1–1 of 50 entries")).toBeInTheDocument();
      expect(queryEntriesSpy).toHaveBeenLastCalledWith(expect.objectContaining({ offset: 0 }));
    });
    expect(screen.queryByText(/Showing 51–50/)).not.toBeInTheDocument();

    await user.click(screen.getByRole("combobox", { name: "Filter by currency" }));
    await user.click(screen.getByRole("option", { name: "ALL" }));

    await waitFor(() => {
      expect(queryEntriesSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({ currencyCode: "ALL" }),
      );
    });

    await user.click(screen.getByRole("combobox", { name: "Filter by tag" }));
    await user.click(screen.getByRole("option", { name: "#ALL" }));

    await waitFor(() => {
      expect(queryEntriesSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({ currencyCode: "ALL", tagName: "ALL" }),
      );
    });
  });

  it("bulk_posts_selected_drafts_and_applies_bulk_tags", async () => {
    const user = userEvent.setup();
    const draftRow: LedgerEntryRow = {
      ...FX_ENTRY_ROW,
      id: "entry-draft-1",
      description: "Draft Vendor Invoice",
      status: "Draft",
      postingIds: ["p-d-1", "p-d-2"],
    };

    vi.spyOn(commands, "queryEntries").mockResolvedValue({
      status: "ok",
      data: {
        items: [draftRow, FX_ENTRY_ROW],
        totalCount: 2,
        booksBalanced: true,
      },
    });
    const bulkPostSpy = vi.spyOn(commands, "bulkPostDrafts").mockResolvedValue({
      status: "ok",
      data: ["entry-draft-1"],
    });
    const bulkTagSpy = vi.spyOn(commands, "bulkTagEntries").mockResolvedValue({
      status: "ok",
      data: ["entry-draft-1", FX_ENTRY_ROW.id],
    });

    renderLedgerPage();

    await screen.findByText("Draft Vendor Invoice");
    await user.click(screen.getByLabelText("Select all entries on page"));

    const postDraftsBtn = await screen.findByRole("button", { name: "Post Drafts (1)" });
    await user.click(postDraftsBtn);
    await waitFor(() => {
      expect(bulkPostSpy).toHaveBeenCalledWith(["entry-draft-1"]);
    });

    await user.click(screen.getByLabelText("Select all entries on page"));
    await user.click(await screen.findByRole("button", { name: "Tag Selected" }));
    const tagInput = screen.getByLabelText("Bulk entry tags");
    await user.type(tagInput, "reconcile-q1{enter}");
    await user.click(screen.getByRole("button", { name: "Apply Tags" }));

    await waitFor(() => {
      expect(bulkTagSpy).toHaveBeenCalledWith(
        ["entry-draft-1", FX_ENTRY_ROW.id],
        ["reconcile-q1"],
        false,
      );
    });
  });
});
