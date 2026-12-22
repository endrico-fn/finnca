import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AccountRegisterView,
  RECONCILIATION_QUERY_KEY,
  ReconcileStatementModal,
  reconciliationHistoryQueryKey,
  reconciliationSessionQueryKey,
} from "@/features/accounts";
import {
  type AccountRegisterResponse_Serialize,
  commands,
  type ReconciliationRecord,
  type ReconciliationSession_Serialize,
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

const SAMPLE_SESSION: ReconciliationSession_Serialize = {
  accountId: "acc-checking",
  accountPath: "Assets:Bank:Mercury",
  currencyCode: "USD",
  symbol: "$",
  exponent: 2,
  lastReconciledDate: "2026-02-28",
  lastReconciledBalanceMinor: 1_000_00,
  clearedBalanceMinor: 500_00,
  candidatePostings: [
    {
      postingId: "post-cleared-1",
      entryId: "entry-1",
      entryDate: "2026-03-05",
      description: "Client retainer",
      payee: "Acme Corp",
      memo: "",
      currencyCode: "USD",
      symbol: "$",
      exponent: 2,
      amountMinor: 500_00,
      reconcileState: "Cleared",
    },
    {
      postingId: "post-uncleared-2",
      entryId: "entry-2",
      entryDate: "2026-03-10",
      description: "Cloud server bill",
      payee: "Hetzner",
      memo: "",
      currencyCode: "USD",
      symbol: "$",
      exponent: 2,
      amountMinor: -125_50,
      reconcileState: "Uncleared",
    },
  ],
};

const SAMPLE_HISTORY: ReconciliationRecord[] = [
  {
    id: "rec-1",
    accountId: "acc-checking",
    statementDate: "2026-02-28",
    statementBalanceMinor: 1_000_00,
    reconciledAt: "2026-03-01T10:15:00Z",
    postingCount: 8,
  },
];

describe("ReconcileStatementModal & Inspector Wiring", () => {
  beforeEach(() => {
    queryClient.clear();

    useSessionStore.setState({
      status: "unlocked",
      session: {
        vaultId: "vault-1",
        vaultName: "Main Books",
        filePath: "/tmp/main.finnca",
        baseCurrency: "USD",
        timeoutSeconds: 900,
        accountCount: 4,
        settings: TEST_SETTINGS,
      },
      vaults: [],
      activeVaultId: "vault-1",
      warningSeconds: null,
      lockReason: null,
    });

    useUiStore.setState({
      activeRoute: "accounts",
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

    vi.spyOn(commands, "getReconciliationSession").mockResolvedValue({
      status: "ok",
      data: SAMPLE_SESSION,
    });
    vi.spyOn(commands, "listReconciliations").mockResolvedValue({
      status: "ok",
      data: SAMPLE_HISTORY,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    queryClient.clear();
  });

  it("uses_vault_scoped_query_keys_under_reconciliation_root", () => {
    expect(RECONCILIATION_QUERY_KEY).toEqual(["reconciliation"]);
    expect(reconciliationSessionQueryKey("vault-1", "acc-1")[0]).toBe("reconciliation");
    expect(reconciliationSessionQueryKey("vault-1", "acc-1")).not.toEqual(
      reconciliationSessionQueryKey("vault-2", "acc-1"),
    );
    expect(reconciliationHistoryQueryKey("vault-1", "acc-1")).not.toEqual(
      reconciliationHistoryQueryKey("vault-2", "acc-1"),
    );
  });

  it("blocks_submission_until_difference_is_exact_zero_and_completes_reconciliation", async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    const completeSpy = vi.spyOn(commands, "completeReconciliation").mockResolvedValue({
      status: "ok",
      data: {
        id: "rec-2",
        accountId: "acc-checking",
        statementDate: "2026-03-31",
        statementBalanceMinor: 1_374_50,
        reconciledAt: "2026-03-31T18:00:00Z",
        postingCount: 2,
      },
    });

    render(
      <QueryClientProvider client={queryClient}>
        <ReconcileStatementModal open onOpenChange={onOpenChange} accountId="acc-checking" />
      </QueryClientProvider>,
    );

    expect(await screen.findByText("Client retainer")).toBeInTheDocument();
    expect(screen.getByText("$1,000.00")).toBeInTheDocument();

    expect(screen.getByText("$1,500.00")).toBeInTheDocument();

    const submitBtn = screen.getByRole("button", { name: /Complete Reconciliation/i });
    expect(submitBtn).toBeDisabled();

    const dateInput = screen.getByLabelText(/Statement Date/i);
    await user.clear(dateInput);
    await user.type(dateInput, "2026-03-31");

    const balanceInput = screen.getByLabelText(/Statement Ending Balance/i);
    await user.type(balanceInput, "1374.50");

    expect(screen.getByText("Δ +$125.50")).toBeInTheDocument();
    expect(submitBtn).toBeDisabled();

    await user.click(screen.getByLabelText(/Select posting 2026-03-10 Cloud server bill/i));
    expect(screen.getByText("Δ 0.00 ✓")).toBeInTheDocument();
    expect(submitBtn).toBeEnabled();

    await user.click(submitBtn);
    await waitFor(() => {
      expect(completeSpy).toHaveBeenCalledWith({
        accountId: "acc-checking",
        statementDate: "2026-03-31",
        statementBalanceExpression: "1374.50",
        postingIds: ["post-cleared-1", "post-uncleared-2"],
      });
      expect(onOpenChange).toHaveBeenCalledWith(false);
    });
  });

  it("renders_reconciliation_history_and_masks_values_in_privacy_mode", async () => {
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={queryClient}>
        <ReconcileStatementModal open onOpenChange={vi.fn()} accountId="acc-checking" />
      </QueryClientProvider>,
    );

    await screen.findByText("Client retainer");
    act(() => {
      useUiStore.getState().setPrivacyMode(true);
    });

    await waitFor(() => {
      expect(screen.queryByText("$1,000.00")).not.toBeInTheDocument();
      expect(screen.queryByText("+$500.00")).not.toBeInTheDocument();
    });

    await user.click(screen.getByRole("tab", { name: /History/i }));
    expect(await screen.findByText("2026-02-28")).toBeInTheDocument();
    expect(screen.queryByText("$1,000.00")).not.toBeInTheDocument();
  });

  it("shows_reconcile_button_only_for_single_currency_asset_or_liability_in_register", async () => {
    const assetRegister: AccountRegisterResponse_Serialize = {
      account: {
        id: "acc-checking",
        path: "Assets:Bank:Mercury",
        accountType: "Asset",
        currencyCode: "USD",
        description: "",
        isSystem: false,
        isPlaceholder: false,
        cashFlowActivity: "Operating",
        isCashEquivalent: true,
        isArchived: false,
        childCount: 0,
        createdAt: "2026-01-01T00:00:00Z",
        balances: [],
        rollupBalances: [],
        rollupBaseTotalMinor: null,
        postingCount: 2,
        lastActivityDate: "2026-03-10",
      },
      summaries: [],
      rows: [],
      totalCount: 0,
    };
    const expenseRegister: AccountRegisterResponse_Serialize = {
      account: {
        id: "acc-exp",
        path: "Expenses:Living:Food",
        accountType: "Expense",
        currencyCode: null,
        description: "",
        isSystem: false,
        isPlaceholder: false,
        cashFlowActivity: "Operating",
        isCashEquivalent: false,
        isArchived: false,
        childCount: 0,
        createdAt: "2026-01-01T00:00:00Z",
        balances: [],
        rollupBalances: [],
        rollupBaseTotalMinor: null,
        postingCount: 0,
        lastActivityDate: null,
      },
      summaries: [],
      rows: [],
      totalCount: 0,
    };

    const getRegisterSpy = vi.spyOn(commands, "getAccountRegister").mockResolvedValue({
      status: "ok",
      data: assetRegister,
    });

    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <AccountRegisterView accountId="acc-checking" onBack={vi.fn()} />
      </QueryClientProvider>,
    );

    expect(await screen.findByRole("button", { name: /Reconcile Statement/i })).toBeInTheDocument();

    getRegisterSpy.mockResolvedValue({ status: "ok", data: expenseRegister });
    rerender(
      <QueryClientProvider client={queryClient}>
        <AccountRegisterView accountId="acc-exp" onBack={vi.fn()} />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(
        screen.queryByRole("button", { name: /Reconcile Statement/i }),
      ).not.toBeInTheDocument();
    });
  });

  it("exposes_unreconcile_in_history_only_under_flexible_personal_policy", async () => {
    const user = userEvent.setup();
    vi.spyOn(commands, "getReconciliationSession").mockResolvedValue({
      status: "ok",
      data: SAMPLE_SESSION,
    });
    vi.spyOn(commands, "listReconciliations").mockResolvedValue({
      status: "ok",
      data: SAMPLE_HISTORY,
    });
    const undoSpy = vi.spyOn(commands, "undoReconciliation").mockResolvedValue({
      status: "ok",
      data: 8,
    });

    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <ReconcileStatementModal open accountId="acc-checking" onOpenChange={vi.fn()} />
      </QueryClientProvider>,
    );

    await user.click(await screen.findByRole("tab", { name: /History/i }));
    const undoBtn = await screen.findByRole("button", { name: "Unreconcile" });
    await user.click(undoBtn);

    await waitFor(() => {
      expect(undoSpy).toHaveBeenCalledWith("rec-1", "acc-checking");
    });

    useSessionStore.setState((state) => ({
      ...state,
      session: state.session
        ? {
            ...state.session,
            settings: {
              ...state.session.settings,
              accountingPolicy: "StrictAudit",
            },
          }
        : null,
    }));

    rerender(
      <QueryClientProvider client={queryClient}>
        <ReconcileStatementModal open accountId="acc-checking" onOpenChange={vi.fn()} />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Unreconcile" })).not.toBeInTheDocument();
    });
  });
});
