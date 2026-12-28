import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type AccountRegisterResponse_Serialize,
  commands,
  type VaultSettings_Serialize,
} from "@/lib/bindings";
import { queryClient } from "@/lib/queryClient";
import { useSessionStore } from "@/stores/sessionStore";
import { useUiStore } from "@/stores/uiStore";
import { AccountRegisterView } from "../AccountRegisterView";

const SAMPLE_SETTINGS: VaultSettings_Serialize = {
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

const SAMPLE_REGISTER: AccountRegisterResponse_Serialize = {
  account: {
    id: "acc-checking",
    path: "Assets:Bank:Checking",
    accountType: "Asset",
    currencyCode: "USD",
    description: "Primary checking account",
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
        amountMinor: 337_450,
        baseEquivalentMinor: 337_450,
      },
    ],
    rollupBalances: [],
    rollupBaseTotalMinor: null,
    postingCount: 2,
    lastActivityDate: "2026-01-15",
  },
  summaries: [
    {
      currencyCode: "USD",
      symbol: "$",
      exponent: 2,
      totalMinor: 337_450,
      clearedMinor: 250_000,
      reconciledMinor: 100_000,
      unclearedCount: 1,
    },
  ],
  rows: [
    {
      postingId: "post-2",
      entryId: "entry-2",
      entryDate: "2026-01-15",
      description: "Weekly Groceries",
      payee: "Fresh Mart",
      status: "Posted",
      reconcileState: "Uncleared",
      counterAccountPath: "Expenses:Food:Groceries",
      isSplit: false,
      currencyCode: "USD",
      symbol: "$",
      exponent: 2,
      amountMinor: -12_550,
      runningBalanceMinor: 337_450,
      memo: "",
      splits: [
        {
          postingId: "post-2",
          accountId: "acc-checking",
          accountPath: "Assets:Bank:Checking",
          isSystemAccount: false,
          currencyCode: "USD",
          symbol: "$",
          exponent: 2,
          amountMinor: -12_550,
          memo: "",
        },
        {
          postingId: "post-2b",
          accountId: "acc-groc",
          accountPath: "Expenses:Food:Groceries",
          isSystemAccount: false,
          currencyCode: "USD",
          symbol: "$",
          exponent: 2,
          amountMinor: 12_550,
          memo: "Organic produce",
        },
      ],
    },
    {
      postingId: "post-1",
      entryId: "entry-1",
      entryDate: "2026-01-10",
      description: "January Paycheck",
      payee: "Acme Corp",
      status: "Posted",
      reconcileState: "Reconciled",
      counterAccountPath: "Split (2 accounts)",
      isSplit: true,
      currencyCode: "USD",
      symbol: "$",
      exponent: 2,
      amountMinor: 250_000,
      runningBalanceMinor: 350_000,
      memo: "Net pay",
      splits: [
        {
          postingId: "post-1",
          accountId: "acc-checking",
          accountPath: "Assets:Bank:Checking",
          isSystemAccount: false,
          currencyCode: "USD",
          symbol: "$",
          exponent: 2,
          amountMinor: 250_000,
          memo: "Net pay",
        },
        {
          postingId: "post-1b",
          accountId: "acc-tax",
          accountPath: "Expenses:Tax:Income",
          isSystemAccount: false,
          currencyCode: "USD",
          symbol: "$",
          exponent: 2,
          amountMinor: 50_000,
          memo: "Withholding",
        },
        {
          postingId: "post-1c",
          accountId: "acc-salary",
          accountPath: "Income:Salary",
          isSystemAccount: false,
          currencyCode: "USD",
          symbol: "$",
          exponent: 2,
          amountMinor: -300_000,
          memo: "Gross",
        },
      ],
    },
  ],
  totalCount: 2,
};

function renderRegister(onBack = vi.fn()) {
  return render(
    <QueryClientProvider client={queryClient}>
      <AccountRegisterView accountId="acc-checking" onBack={onBack} />
    </QueryClientProvider>,
  );
}

describe("AccountRegisterView", () => {
  beforeEach(() => {
    queryClient.clear();
    useSessionStore.setState({
      status: "unlocked",
      session: {
        vaultId: "vault-1",
        vaultName: "Personal",
        filePath: "/tmp/personal.finnca",
        baseCurrency: "USD",
        timeoutSeconds: 900,
        accountCount: 6,
        settings: SAMPLE_SETTINGS,
      },
      vaults: [],
      activeVaultId: "vault-1",
      warningSeconds: null,
      lockReason: null,
    });
    useUiStore.setState({
      activeRoute: "accounts",
      privacyMode: false,
      activeAccountRegisterId: "acc-checking",
      toasts: [],
    });

    vi.spyOn(commands, "getSettings").mockResolvedValue({ status: "ok", data: SAMPLE_SETTINGS });
    vi.spyOn(commands, "getAccountRegister").mockResolvedValue({
      status: "ok",
      data: SAMPLE_REGISTER,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    queryClient.clear();
  });

  it("renders_summary_strip_running_balances_journal_splits_and_inline_reconcile_toggle", async () => {
    const user = userEvent.setup();
    const updateReconcileSpy = vi
      .spyOn(commands, "updatePostingReconcileState")
      .mockResolvedValue({ status: "ok", data: ["post-2"] });

    renderRegister();

    expect(await screen.findByText("Weekly Groceries")).toBeInTheDocument();
    expect(screen.getAllByText("$3,374.50").length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText("$3,500.00")).toBeInTheDocument();
    expect(screen.getAllByText("$2,500.00").length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText("$1,000.00")).toBeInTheDocument();
    expect(screen.getByText("Split (2 accounts)")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Journal" }));
    expect(await screen.findByText("Organic produce")).toBeInTheDocument();
    expect(screen.getByText("Withholding")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Reconcile state Uncleared" }));
    await waitFor(() => {
      expect(updateReconcileSpy).toHaveBeenCalledWith(["post-2"], "Cleared");
    });

    expect(screen.getByRole("button", { name: "Reconcile state Reconciled" })).toBeDisabled();
  });

  it("filters_by_reconcile_state_and_search_and_resets_when_account_changes", async () => {
    const user = userEvent.setup();
    const registerSpy = vi.spyOn(commands, "getAccountRegister");

    const { rerender } = renderRegister();
    expect(await screen.findByText("Weekly Groceries")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Uncleared" }));
    await waitFor(() => {
      expect(registerSpy).toHaveBeenLastCalledWith(
        "acc-checking",
        expect.objectContaining({ reconcileState: "Uncleared" }),
      );
    });

    await user.type(screen.getByPlaceholderText("Search payee, memo, counter..."), "Fresh");
    await waitFor(() => {
      expect(registerSpy).toHaveBeenLastCalledWith(
        "acc-checking",
        expect.objectContaining({ search: "Fresh" }),
      );
    });

    // Switching accountId must reset filters back to defaults.
    rerender(
      <QueryClientProvider client={queryClient}>
        <AccountRegisterView accountId="acc-savings" onBack={vi.fn()} />
      </QueryClientProvider>,
    );
    await waitFor(() => {
      expect(registerSpy).toHaveBeenLastCalledWith(
        "acc-savings",
        expect.objectContaining({ search: null, reconcileState: null }),
      );
    });
  });

  it("masks_monetary_values_in_privacy_mode_and_locks_session_on_vault_locked_ipc_error", async () => {
    useUiStore.setState({ privacyMode: true });
    renderRegister();

    expect(await screen.findByText("Weekly Groceries")).toBeInTheDocument();
    expect(screen.queryByText("$3,374.50")).not.toBeInTheDocument();
    expect(screen.queryByText("$3,500.00")).not.toBeInTheDocument();

    vi.spyOn(commands, "getAccountRegister").mockResolvedValueOnce({
      status: "error",
      error: { code: "VaultLocked" },
    });
    await queryClient.invalidateQueries();
    await waitFor(() => {
      expect(useSessionStore.getState().status).toBe("locked");
    });
  });
});
