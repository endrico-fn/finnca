import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  budgetsQueryKey,
  PLANNING_QUERY_KEY,
  PlanningPage,
  scheduledQueryKey,
} from "@/features/planning";
import {
  type AccountListItem_Serialize,
  type BudgetProgressItem_Serialize,
  type CurrencyDef,
  commands,
  type ScheduledEntryItem_Serialize,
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

const TEST_CURRENCIES: CurrencyDef[] = [
  { code: "USD", name: "US Dollar", symbol: "$", exponent: 2, isCustom: false },
  { code: "EUR", name: "Euro", symbol: "€", exponent: 2, isCustom: false },
];

const TEST_ACCOUNTS: AccountListItem_Serialize[] = [
  {
    id: "acc-bank",
    path: "Assets:Bank:Mercury",
    accountType: "Asset",
    currencyCode: "USD",
    description: "Operating checking",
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
    postingCount: 4,
    lastActivityDate: "2026-03-10",
  },
  {
    id: "acc-bank-eur",
    path: "Assets:Bank:WiseEUR",
    accountType: "Asset",
    currencyCode: "EUR",
    description: "Euro operating account",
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
  {
    id: "acc-salary",
    path: "Income:Salary:Primary",
    accountType: "Income",
    currencyCode: null,
    description: "Primary salary",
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
    postingCount: 1,
    lastActivityDate: "2026-03-10",
  },
  {
    id: "acc-cloud",
    path: "Expenses:Operations:Cloud",
    accountType: "Expense",
    currencyCode: null,
    description: "Cloud hosting",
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
    postingCount: 2,
    lastActivityDate: "2026-03-10",
  },
  {
    id: "acc-food",
    path: "Expenses:Living:Food",
    accountType: "Expense",
    currencyCode: null,
    description: "Dining & groceries",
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
    postingCount: 3,
    lastActivityDate: "2026-03-10",
  },
];

const FIRST_BUDGET: BudgetProgressItem_Serialize = {
  id: "bud-food",
  accountPathPrefix: "Expenses:Living",
  currencyCode: "USD",
  symbol: "$",
  exponent: 2,
  periodType: "Monthly",
  periodStart: "2026-03-01",
  periodEnd: "2026-03-31",
  limitMinor: 500_00,
  rollover: true,
  rolloverCarryMinor: 50_00,
  effectiveLimitMinor: 550_00,
  spentMinor: 440_00,
  remainingMinor: 110_00,
  dailySafeSpendMinor: 11_00,
  usedPct: "80.0",
  status: "NearLimit",
  isActive: true,
  startDate: null,
  missingFxCurrencies: [],
};

const SAMPLE_BUDGETS: BudgetProgressItem_Serialize[] = [
  FIRST_BUDGET,
  {
    id: "bud-cloud",
    accountPathPrefix: "Expenses:Operations:Cloud",
    currencyCode: "USD",
    symbol: "$",
    exponent: 2,
    periodType: "Monthly",
    periodStart: "2026-03-01",
    periodEnd: "2026-03-31",
    limitMinor: 200_00,
    rollover: false,
    rolloverCarryMinor: 0,
    effectiveLimitMinor: 200_00,
    spentMinor: 250_00,
    remainingMinor: -50_00,
    dailySafeSpendMinor: 0,
    usedPct: "125.0",
    status: "Exceeded",
    isActive: true,
    startDate: null,
    missingFxCurrencies: [],
  },
];

const FIRST_SCHEDULED: ScheduledEntryItem_Serialize = {
  id: "sched-due",
  title: "Hetzner Servers",
  frequency: "Monthly",
  nextDueDate: "2026-03-15",
  isOverdue: true,
  isDueToday: false,
  daysUntilDue: -3,
  template: {
    kind: "Expense",
    description: "Monthly compute invoice",
    payee: "Hetzner Online",
    fromAccountId: "acc-bank",
    toAccountId: "acc-cloud",
    amountExpression: "89.50",
    currencyCode: "USD",
    tags: ["infra"],
  },
  fromAccountPath: "Assets:Bank:Mercury",
  toAccountPath: "Expenses:Operations:Cloud",
  autoPost: true,
  isActive: true,
  anchorDay: null,
  endDate: null,
};

const SAMPLE_SCHEDULED: ScheduledEntryItem_Serialize[] = [
  FIRST_SCHEDULED,
  {
    id: "sched-upcoming",
    title: "Weekly Groceries",
    frequency: "Weekly",
    nextDueDate: "2026-03-25",
    isOverdue: false,
    isDueToday: false,
    daysUntilDue: 7,
    template: {
      kind: "Expense",
      description: "Fresh groceries",
      payee: "Market",
      fromAccountId: "acc-bank",
      toAccountId: "acc-food",
      amountExpression: "120.00",
      currencyCode: "USD",
      tags: [],
    },
    fromAccountPath: "Assets:Bank:Mercury",
    toAccountPath: "Expenses:Living:Food",
    autoPost: false,
    isActive: true,
    anchorDay: null,
    endDate: null,
  },
];

function renderPlanningPage() {
  return render(
    <QueryClientProvider client={queryClient}>
      <PlanningPage baseCurrency="USD" />
    </QueryClientProvider>,
  );
}

describe("PlanningPage Budgets & Scheduled Workbench", () => {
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
        vaultName: "Main Books",
        filePath: "/tmp/main.finnca",
        baseCurrency: "USD",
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
      activeRoute: "planning",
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

    vi.spyOn(commands, "listBudgets").mockResolvedValue({
      status: "ok",
      data: SAMPLE_BUDGETS,
    });
    vi.spyOn(commands, "listScheduled").mockResolvedValue({
      status: "ok",
      data: SAMPLE_SCHEDULED,
    });
    vi.spyOn(commands, "listAccounts").mockResolvedValue({
      status: "ok",
      data: TEST_ACCOUNTS,
    });
    vi.spyOn(commands, "listCurrencies").mockResolvedValue({
      status: "ok",
      data: TEST_CURRENCIES,
    });
    vi.spyOn(commands, "listTags").mockResolvedValue({
      status: "ok",
      data: [{ id: "tag-1", name: "infra", colorToken: "info" }],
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

  it("uses_vault_scoped_query_keys_under_planning_root", () => {
    expect(PLANNING_QUERY_KEY).toEqual(["planning"]);
    expect(budgetsQueryKey("vault-1", null)[0]).toBe("planning");
    expect(budgetsQueryKey("vault-1", null)).not.toEqual(budgetsQueryKey("vault-2", null));
    expect(scheduledQueryKey("vault-1", null)[0]).toBe("planning");
    expect(scheduledQueryKey("vault-1", null)).not.toEqual(scheduledQueryKey("vault-2", null));
  });

  it("renders_budget_progress_rollover_carry_status_badges_and_creates_new_budget", async () => {
    const user = userEvent.setup();
    const upsertSpy = vi.spyOn(commands, "upsertBudget").mockResolvedValue({
      status: "ok",
      data: {
        ...FIRST_BUDGET,
        id: "bud-new",
        accountPathPrefix: "Expenses:Operations",
        limitMinor: 750_00,
        effectiveLimitMinor: 750_00,
        spentMinor: 0,
        remainingMinor: 750_00,
        dailySafeSpendMinor: 25_00,
        usedPct: "0.0",
        status: "OnTrack",
      },
    });

    renderPlanningPage();

    expect(await screen.findByLabelText("Expenses:Living")).toBeInTheDocument();
    expect(screen.getByLabelText("Expenses:Operations:Cloud")).toBeInTheDocument();
    expect(screen.getByText("Rollover +$50.00")).toBeInTheDocument();
    expect(screen.getByText("$440.00")).toBeInTheDocument();
    expect(screen.getByText("$110.00")).toBeInTheDocument();
    expect(screen.getByText("$11.00")).toBeInTheDocument();
    expect(screen.getByText("80.0%")).toBeInTheDocument();
    expect(screen.getByText("125.0%")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /New Budget/i }));
    const dialog = await screen.findByRole("dialog");

    await user.click(within(dialog).getByRole("button", { name: "Expenses:Operations" }));
    await user.type(within(dialog).getByLabelText(/Period Limit/i), "750.00");
    await user.click(within(dialog).getByRole("radio", { name: /Quarterly/i }));
    await user.click(within(dialog).getByRole("switch", { name: /Surplus Rollover/i }));
    await user.click(within(dialog).getByRole("button", { name: /Create Budget/i }));

    await waitFor(() => {
      expect(upsertSpy).toHaveBeenCalledWith({
        id: null,
        accountPathPrefix: "Expenses:Operations",
        currencyCode: "USD",
        limitExpression: "750.00",
        periodType: "Quarterly",
        rollover: true,
        isActive: true,
        startDate: null,
      });
    });
  });

  it("renders_scheduled_due_queue_and_executes_post_now_and_skip", async () => {
    const user = userEvent.setup();
    const postSpy = vi.spyOn(commands, "postScheduledNow").mockResolvedValue({
      status: "ok",
      data: {
        id: "je-posted",
        entryDate: "2026-03-15",
        description: "Monthly compute invoice",
        payee: "Hetzner Online",
        status: "Posted",
        entryMode: "Quick",
        referenceNo: "",
        reversalOfId: null,
        reversedById: null,
        createdAt: "2026-03-15T00:00:00Z",
        updatedAt: "2026-03-15T00:00:00Z",
        tags: [],
        postings: [],
      },
    });
    const skipSpy = vi.spyOn(commands, "skipScheduled").mockResolvedValue({
      status: "ok",
      data: {
        ...FIRST_SCHEDULED,
        nextDueDate: "2026-04-15",
        isOverdue: false,
        daysUntilDue: 28,
      },
    });

    renderPlanningPage();

    await user.click(screen.getByRole("tab", { name: /Scheduled/i }));
    expect(await screen.findByText("Due & Overdue Queue")).toBeInTheDocument();
    expect(screen.getAllByText("Hetzner Servers").length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("$89.50").length).toBeGreaterThanOrEqual(1);

    await user.click(screen.getByRole("button", { name: /Post Now/i }));
    await waitFor(() => {
      expect(postSpy).toHaveBeenCalledWith("sched-due", null);
    });

    await user.click(screen.getAllByRole("button", { name: /^Skip$/i })[0] as HTMLElement);
    await waitFor(() => {
      expect(skipSpy).toHaveBeenCalledWith("sched-due");
    });
  });

  it("masks_all_budget_and_scheduled_amounts_in_privacy_mode", async () => {
    const user = userEvent.setup();
    renderPlanningPage();

    await screen.findByText("$440.00");

    act(() => {
      useUiStore.getState().setPrivacyMode(true);
    });

    await waitFor(() => {
      expect(screen.queryByText("$440.00")).not.toBeInTheDocument();
      expect(screen.queryByText("Rollover +$50.00")).not.toBeInTheDocument();
      expect(screen.queryByText("Rollover +••••••")).not.toBeInTheDocument();
      expect(screen.getByText("Rollover ••••••")).toBeInTheDocument();
      expect(screen.queryByText("80.0%")).not.toBeInTheDocument();
    });
    expect(screen.getAllByText("••••••").length).toBeGreaterThanOrEqual(8);

    await user.click(screen.getByRole("tab", { name: /Scheduled/i }));
    await waitFor(() => {
      expect(screen.queryByText("$89.50")).not.toBeInTheDocument();
      expect(screen.queryByText("$120.00")).not.toBeInTheDocument();
    });
  });

  it("enforces_single_currency_alignment_in_scheduled_modal", async () => {
    const user = userEvent.setup();
    const upsertSpy = vi.spyOn(commands, "upsertScheduled");

    renderPlanningPage();

    await user.click(screen.getByRole("tab", { name: /Scheduled/i }));
    await user.click(screen.getByRole("button", { name: /New Schedule/i }));
    const dialog = await screen.findByRole("dialog");

    await user.click(within(dialog).getByRole("button", { name: "Income" }));
    await user.click(within(dialog).getByRole("button", { name: /Scheduled From Account/i }));
    await user.click(await screen.findByRole("option", { name: /Income.*Salary.*Primary/i }));
    await user.click(within(dialog).getByRole("button", { name: /Scheduled To Account/i }));
    await user.click(await screen.findByRole("option", { name: /Assets.*Bank.*WiseEUR/i }));

    const currencyCombo = within(dialog).getByRole("button", { name: /Scheduled Currency/i });
    expect(currencyCombo).toBeDisabled();
    expect(currencyCombo).toHaveTextContent("EUR");

    await user.click(within(dialog).getByRole("button", { name: "Transfer" }));
    await user.click(within(dialog).getByRole("button", { name: /Scheduled From Account/i }));
    await user.click(await screen.findByRole("option", { name: /Assets.*Bank.*Mercury/i }));

    expect(
      within(dialog).getByText(
        /Scheduled entries require matching account currencies \(USD ≠ EUR\)/i,
      ),
    ).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: /Create Schedule/i })).toBeDisabled();
    expect(upsertSpy).not.toHaveBeenCalled();
  });

  it("navigates_budget_periods_and_supports_scheduled_calendar_and_post_all_due", async () => {
    const user = userEvent.setup();
    const listBudgetsSpy = vi.spyOn(commands, "listBudgets").mockResolvedValue({
      status: "ok",
      data: SAMPLE_BUDGETS,
    });
    const now = new Date();
    const thisMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
    const calendarDueItem: ScheduledEntryItem_Serialize = {
      ...FIRST_SCHEDULED,
      id: "sched-cal-1",
      title: "Studio Hosting",
      nextDueDate: `${thisMonth}-10`,
      isOverdue: true,
      isDueToday: false,
    };
    vi.spyOn(commands, "listScheduled").mockResolvedValue({
      status: "ok",
      data: [calendarDueItem],
    });
    const postSpy = vi.spyOn(commands, "postScheduledNow").mockResolvedValue({
      status: "ok",
      data: {
        id: "je-cal-1",
        entryDate: `${thisMonth}-10`,
        description: "Hosting",
        payee: "Hetzner",
        status: "Posted",
        entryMode: "Quick",
        referenceNo: "",
        reversalOfId: null,
        reversedById: null,
        createdAt: `${thisMonth}-10T00:00:00Z`,
        updatedAt: `${thisMonth}-10T00:00:00Z`,
        tags: [],
        postings: [],
      },
    });

    renderPlanningPage();

    await screen.findByText("Evaluation Date");
    await user.click(screen.getByRole("button", { name: /^Next$/i }));
    await waitFor(() => {
      expect(listBudgetsSpy).toHaveBeenCalledWith(expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/));
    });
    await user.click(screen.getByRole("button", { name: /^Current$/i }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: /^Current$/i })).toBeDisabled();
    });

    await user.click(screen.getByRole("tab", { name: /Scheduled/i }));
    await user.click(await screen.findByRole("button", { name: "Calendar" }));
    expect(await screen.findByText("Projected Outflow")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: `${thisMonth}-10` }));

    await user.click(screen.getByRole("button", { name: /Schedule Here/i }));
    const modal = await screen.findByRole("dialog", { name: "New Scheduled Entry" });
    expect(within(modal).getByLabelText(/Next Due Date/i)).toHaveValue(`${thisMonth}-10`);
    await user.click(within(modal).getByRole("button", { name: "Cancel" }));

    await user.click(
      screen.getAllByRole("button", { name: /Post All Due \(1\)/i })[0] as HTMLElement,
    );
    await waitFor(() => {
      expect(postSpy).toHaveBeenCalledWith("sched-cal-1", null);
    });
  });
});
