import { QueryClientProvider } from "@tanstack/react-query";
import type { Channel } from "@tauri-apps/api/core";
import type { EventCallback } from "@tauri-apps/api/event";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AutomationRulesPanel } from "@/features/workspace/AutomationRulesPanel";
import { PortabilityPanel } from "@/features/workspace/PortabilityPanel";
import { rulesListQueryKey } from "@/features/workspace/queryKeys";
import { SettingsView } from "@/features/workspace/SettingsView";
import { useSessionBridge } from "@/hooks/useSessionBridge";
import {
  type AccountListItem_Serialize,
  type AutomationRuleItem,
  type CurrencyDef,
  commands,
  events,
  type ImportProgress,
  type ScheduledDueNotice,
  type VaultSettings_Serialize,
} from "@/lib/bindings";
import { queryClient } from "@/lib/queryClient";
import { useSessionStore } from "@/stores/sessionStore";
import { useUiStore } from "@/stores/uiStore";

const mockRuntime = vi.hoisted(() => {
  const createdChannels: Array<{ onmessage?: (msg: unknown) => void }> = [];

  class MockChannel<T = unknown> {
    id = 1;
    onmessage: (response: T) => void;
    constructor(onmessage?: (response: T) => void) {
      this.onmessage = onmessage ?? (() => {});
      createdChannels.push(this as unknown as { onmessage?: (msg: unknown) => void });
    }
    toJSON() {
      return "__CHANNEL__:1";
    }
  }

  return {
    createdChannels,
    MockChannel,
  };
});

vi.mock("@tauri-apps/api/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tauri-apps/api/core")>();
  return {
    ...actual,
    Channel: mockRuntime.MockChannel,
  };
});

const TEST_CURRENCIES: CurrencyDef[] = [
  { code: "USD", name: "US Dollar", symbol: "$", exponent: 2, isCustom: false },
];

const TEST_ACCOUNTS: AccountListItem_Serialize[] = [
  {
    id: "acc-bank",
    path: "Assets:Bank:Mercury",
    accountType: "Asset",
    currencyCode: "USD",
    description: "Checking",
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
    id: "acc-exp",
    path: "Expenses:Living:Misc",
    accountType: "Expense",
    currencyCode: null,
    description: "Fallback expense",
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
    postingCount: 1,
    lastActivityDate: "2026-03-10",
  },
  {
    id: "acc-inc",
    path: "Income:Revenue:Consulting",
    accountType: "Income",
    currencyCode: null,
    description: "Fallback income",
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
];

const SAMPLE_RULES: AutomationRuleItem[] = [
  {
    id: "rule-1",
    name: "Cloud Vendors",
    priority: 20,
    matchField: "Payee",
    matchPattern: "aws|hetzner",
    targetAccountId: "acc-cloud",
    targetAccountPath: "Expenses:Operations:Cloud",
    tagNames: ["infra"],
    isActive: true,
  },
];

const SAMPLE_SETTINGS: VaultSettings_Serialize = {
  baseCurrency: "USD",
  fiscalYearStartMonth: 1,
  accountingPolicy: "FlexiblePersonal",
  dateFormat: "YYYY-MM-DD",
  defaultEntryMode: "Quick",
  timeoutSeconds: 900,
  lockOnMinimize: false,
  lockOnSuspend: true,
  density: "Compact",
  animationLevel: "Full",
  privacyModeDefault: false,
  lockBeforeDate: null,
};

function BridgeHarness() {
  useSessionBridge();
  return null;
}

describe("AutomationRulesPanel, PortabilityPanel, SettingsView & ScheduledDueNotice", () => {
  const originalHasPointerCapture = Element.prototype.hasPointerCapture;
  const originalReleasePointerCapture = Element.prototype.releasePointerCapture;
  const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
  const originalWindowScrollTo = window.scrollTo;

  beforeEach(() => {
    queryClient.clear();
    mockRuntime.createdChannels.length = 0;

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
        accountCount: 4,
        settings: SAMPLE_SETTINGS,
      },
      vaults: [],
      activeVaultId: "vault-1",
      warningSeconds: null,
      lockReason: null,
    });

    useUiStore.setState({
      activeRoute: "settings",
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

    vi.spyOn(commands, "listRules").mockResolvedValue({ status: "ok", data: SAMPLE_RULES });
    vi.spyOn(commands, "listAccounts").mockResolvedValue({ status: "ok", data: TEST_ACCOUNTS });
    vi.spyOn(commands, "listCurrencies").mockResolvedValue({ status: "ok", data: TEST_CURRENCIES });
    vi.spyOn(commands, "listTags").mockResolvedValue({
      status: "ok",
      data: [{ id: "tag-1", name: "infra", colorToken: "info" }],
    });
    vi.spyOn(commands, "getSettings").mockResolvedValue({ status: "ok", data: SAMPLE_SETTINGS });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    queryClient.clear();
    Element.prototype.hasPointerCapture = originalHasPointerCapture;
    Element.prototype.releasePointerCapture = originalReleasePointerCapture;
    HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
    window.scrollTo = originalWindowScrollTo;
  });

  it("uses_vault_scoped_rules_query_key_and_supports_rules_crud", async () => {
    expect(rulesListQueryKey("vault-1")[0]).toBe("rules");
    expect(rulesListQueryKey("vault-1")).not.toEqual(rulesListQueryKey("vault-2"));

    const user = userEvent.setup();
    const upsertSpy = vi.spyOn(commands, "upsertRule").mockResolvedValue({
      status: "ok",
      data: {
        id: "rule-2",
        name: "Grocery Stores",
        priority: 15,
        matchField: "Any",
        matchPattern: "wholefoods",
        targetAccountId: "acc-exp",
        targetAccountPath: "Expenses:Living:Misc",
        tagNames: ["groceries"],
        isActive: true,
      },
    });
    const deleteSpy = vi.spyOn(commands, "deleteRule").mockResolvedValue({
      status: "ok",
      data: null,
    });

    render(
      <QueryClientProvider client={queryClient}>
        <AutomationRulesPanel />
      </QueryClientProvider>,
    );

    expect(await screen.findByText("Cloud Vendors")).toBeInTheDocument();
    expect(screen.getByText("P20")).toBeInTheDocument();
    expect(screen.getByText("aws|hetzner")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /New Rule/i }));
    const dialog = await screen.findByRole("dialog");

    await user.type(within(dialog).getByLabelText(/Rule Name/i), "Grocery Stores");
    const priorityInput = within(dialog).getByLabelText(/Priority/i);
    await user.clear(priorityInput);
    await user.type(priorityInput, "15");
    await user.type(within(dialog).getByLabelText(/Match Pattern/i), "wholefoods");
    await user.click(within(dialog).getByRole("button", { name: /Target Account/i }));
    await user.click(await screen.findByRole("option", { name: /Expenses.*Living.*Misc/i }));
    const tagsInput = within(dialog).getByLabelText(/Rule tags/i);
    await user.type(tagsInput, "groceries{enter}");
    await user.click(within(dialog).getByRole("button", { name: /Create Rule/i }));

    await waitFor(() => {
      expect(upsertSpy).toHaveBeenCalledWith({
        id: null,
        name: "Grocery Stores",
        priority: 15,
        matchField: "Any",
        matchPattern: "wholefoods",
        targetAccountId: "acc-exp",
        tagNames: ["groceries"],
        isActive: true,
      });
    });

    await user.click(await screen.findByRole("button", { name: /Delete rule Cloud Vendors/i }));
    const confirmDeleteDialog = await screen.findByRole("dialog", {
      name: "Delete Automation Rule",
    });
    await user.click(within(confirmDeleteDialog).getByRole("button", { name: "Confirm Delete" }));
    await waitFor(() => {
      expect(deleteSpy).toHaveBeenCalledWith("rule-1");
    });
  });

  it("rejects_automation_rule_priority_outside_i32_bounds", async () => {
    const user = userEvent.setup();
    const upsertSpy = vi.spyOn(commands, "upsertRule");

    render(
      <QueryClientProvider client={queryClient}>
        <AutomationRulesPanel />
      </QueryClientProvider>,
    );

    await screen.findByText("Cloud Vendors");
    await user.click(screen.getByRole("button", { name: /New Rule/i }));
    const dialog = await screen.findByRole("dialog");

    await user.type(within(dialog).getByLabelText(/Rule Name/i), "Overflow Priority Rule");
    const priorityInput = within(dialog).getByLabelText(/Priority/i);
    await user.clear(priorityInput);
    await user.type(priorityInput, "2147483648");
    await user.type(within(dialog).getByLabelText(/Match Pattern/i), "overflow");
    await user.click(within(dialog).getByRole("button", { name: /Target Account/i }));
    await user.click(await screen.findByRole("option", { name: /Expenses.*Living.*Misc/i }));
    await user.click(within(dialog).getByRole("button", { name: /Create Rule/i }));

    expect(
      await within(dialog).findByText(
        /Priority must be a whole integer between -2147483648 and 2147483647\./i,
      ),
    ).toBeInTheDocument();
    expect(upsertSpy).not.toHaveBeenCalled();
  });

  it("previews_and_streams_import_export_and_encrypted_backup_channels", async () => {
    const user = userEvent.setup();
    const pickOpenSpy = vi
      .spyOn(commands, "pickOpenFile")
      .mockResolvedValue({ status: "ok", data: "/tmp/bank-march.csv" });
    const pickSaveSpy = vi
      .spyOn(commands, "pickSaveFile")
      .mockResolvedValueOnce({ status: "ok", data: "/tmp/exported-ledger.csv" })
      .mockResolvedValueOnce({ status: "ok", data: "/tmp/main-backup.finnca" });

    const previewSpy = vi.spyOn(commands, "previewImport").mockResolvedValue({
      status: "ok",
      data: {
        format: "Csv",
        headers: ["Date", "Description", "Amount"],
        totalRows: 2,
        duplicateCount: 1,
        warnings: [],
        rows: [
          {
            rowIndex: 0,
            entryDate: "2026-03-01",
            payee: "Hetzner Online",
            description: "Cloud compute",
            amountMinor: -45_00,
            currencyCode: "USD",
            suggestedAccountId: "acc-cloud",
            suggestedAccountPath: "Expenses:Operations:Cloud",
            suggestedTags: ["infra"],
            isDuplicate: false,
            matchedRuleName: "Cloud Vendors",
          },
          {
            rowIndex: 1,
            entryDate: "2026-03-02",
            payee: "Acme Corp",
            description: "Invoice 101",
            amountMinor: 1_200_00,
            currencyCode: "USD",
            suggestedAccountId: null,
            suggestedAccountPath: null,
            suggestedTags: [],
            isDuplicate: true,
            matchedRuleName: null,
          },
        ],
      },
    });

    const executeSpy = vi
      .spyOn(commands, "executeImport")
      .mockImplementation(async (_input, channel) => {
        act(() => {
          channel.onmessage({ processed: 1, total: 2, imported: 1, skippedDuplicates: 0 });
          channel.onmessage({ processed: 2, total: 2, imported: 1, skippedDuplicates: 1 });
        });
        return {
          status: "ok",
          data: {
            imported: 1,
            skippedDuplicates: 1,
            warnings: ["Row 3: skipped zero-amount row"],
          },
        };
      });

    const exportSpy = vi
      .spyOn(commands, "exportLedger")
      .mockImplementation(async (_format, path, channel) => {
        act(() => {
          channel.onmessage({ stage: "Writing CSV rows", percent: 100, outputPath: path });
        });
        return {
          status: "ok",
          data: { format: "Csv", outputPath: path, entryCount: 14 },
        };
      });

    const backupSpy = vi
      .spyOn(commands, "exportEncryptedBackup")
      .mockImplementation(async (destPath, channel) => {
        act(() => {
          channel.onmessage({
            stage: "Encrypted backup complete",
            percent: 100,
            outputPath: destPath,
          });
        });
        return {
          status: "ok",
          data: { outputPath: destPath, sizeBytes: 16384, integrityVerified: true },
        };
      });

    render(
      <QueryClientProvider client={queryClient}>
        <PortabilityPanel />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(commands.listAccounts).toHaveBeenCalled();
    });

    await user.click(screen.getByRole("button", { name: /Browse\.\.\./i }));
    expect(pickOpenSpy).toHaveBeenCalledWith({
      title: "Select CSV Statement",
      defaultName: null,
      filters: [{ name: "CSV Statement", extensions: ["csv", "tsv", "txt"] }],
    });
    expect(screen.getByLabelText(/Source File Path/i)).toHaveValue("/tmp/bank-march.csv");

    await user.click(screen.getByRole("button", { name: /^Source Account$/i }));
    await user.click(await screen.findByRole("option", { name: /Assets.*Bank.*Mercury/i }));

    await user.click(screen.getByRole("button", { name: /Preview Import/i }));
    await waitFor(() => {
      expect(previewSpy).toHaveBeenCalledWith({
        format: "Csv",
        filePath: "/tmp/bank-march.csv",
        sourceAccountId: "acc-bank",
        csvMapping: null,
      });
    });

    expect(await screen.findByText("Cloud Vendors")).toBeInTheDocument();
    expect(screen.getByText("-$45.00")).toBeInTheDocument();
    expect(screen.getByText("1 duplicate(s)")).toBeInTheDocument();
    expect(screen.getAllByText("Duplicate").length).toBeGreaterThanOrEqual(2);

    await user.click(screen.getByRole("button", { name: /Run Import/i }));
    await waitFor(() => {
      expect(executeSpy).toHaveBeenCalledTimes(1);
    });
    const passedImportChannel = executeSpy.mock.calls[0]?.[1] as unknown as Channel<ImportProgress>;
    expect(passedImportChannel).toBeInstanceOf(mockRuntime.MockChannel);
    expect(
      await screen.findByText(/Import finished: 1 entry\(ies\) saved, 1 duplicate\(s\) skipped\./i),
    ).toBeInTheDocument();
    expect(screen.getByText("1 warning(s)")).toBeInTheDocument();
    expect(screen.getByText("Row 3: skipped zero-amount row")).toBeInTheDocument();

    const saveAsButtons = screen.getAllByRole("button", { name: /Save As\.\.\./i });
    await user.click(saveAsButtons[0] as HTMLElement);
    expect(pickSaveSpy).toHaveBeenNthCalledWith(1, {
      title: "Export Ledger (CSV)",
      defaultName: "finnca-ledger.csv",
      filters: [{ name: "CSV Ledger", extensions: ["csv"] }],
    });
    await user.click(screen.getByRole("button", { name: /^Export$/i }));
    await waitFor(() => {
      expect(exportSpy).toHaveBeenCalledWith(
        "Csv",
        "/tmp/exported-ledger.csv",
        expect.any(mockRuntime.MockChannel),
      );
    });
    expect(
      await screen.findByText(/Exported 14 journal entry\(ies\) \(Csv\)/i),
    ).toBeInTheDocument();

    await user.click(saveAsButtons[1] as HTMLElement);
    expect(pickSaveSpy).toHaveBeenNthCalledWith(2, {
      title: "Save Encrypted Vault Backup",
      defaultName: "main-books-backup.finnca",
      filters: [{ name: "Finnca Encrypted Vault", extensions: ["finnca"] }],
    });
    await user.click(screen.getByRole("button", { name: /Export Encrypted Backup/i }));
    await waitFor(() => {
      expect(backupSpy).toHaveBeenCalledWith(
        "/tmp/main-backup.finnca",
        expect.any(mockRuntime.MockChannel),
      );
    });
    expect(await screen.findByText("INTEGRITY VERIFIED")).toBeInTheDocument();
    expect(screen.getByText(/16384 bytes/i)).toBeInTheDocument();
  });

  it("navigates_settings_tabs_and_displays_keyboard_shortcuts_cheatsheet", async () => {
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={queryClient}>
        <SettingsView />
      </QueryClientProvider>,
    );

    expect(await screen.findByText("Accounting & Multi-Currency Reporting")).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: /Automation Rules/i }));
    expect(await screen.findByText("Payee & Description Automation Rules")).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: /Data & Portability/i }));
    expect(await screen.findByText("Import Wizard")).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: /Interface & Shortcuts/i }));
    expect(await screen.findByText("Keyboard Shortcuts")).toBeInTheDocument();
    expect(screen.getByText("Toggle Privacy Mode masking")).toBeInTheDocument();
    expect(screen.getByText("Go to Planning (Budgets & Scheduled)")).toBeInTheDocument();
  });

  it("pushes_toast_on_scheduled_due_notice_when_unlocked", async () => {
    let listener: EventCallback<ScheduledDueNotice> | null = null;
    vi.spyOn(events.vaultLocked, "listen").mockResolvedValue(() => {});
    vi.spyOn(events.sessionTimeoutWarning, "listen").mockResolvedValue(() => {});
    vi.spyOn(events.ledgerMutated, "listen").mockResolvedValue(() => {});
    vi.spyOn(events.scheduledDueNotice, "listen").mockImplementation(async (cb) => {
      listener = cb;
      return () => {};
    });

    render(<BridgeHarness />);

    await waitFor(() => {
      expect(listener).not.toBeNull();
    });

    act(() => {
      listener?.({ event: "scheduled-due-notice", id: 1, payload: { count: 3 } });
    });

    expect(useUiStore.getState().toasts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          tone: "warning",
          title: "3 scheduled transaction(s) due",
        }),
      ]),
    );
  });

  it("defers_scheduled_due_notice_until_unlock_completes", async () => {
    let listener: EventCallback<ScheduledDueNotice> | null = null;
    vi.spyOn(events.vaultLocked, "listen").mockResolvedValue(() => {});
    vi.spyOn(events.sessionTimeoutWarning, "listen").mockResolvedValue(() => {});
    vi.spyOn(events.ledgerMutated, "listen").mockResolvedValue(() => {});
    vi.spyOn(events.scheduledDueNotice, "listen").mockImplementation(async (cb) => {
      listener = cb;
      return () => {};
    });

    useSessionStore.setState({ status: "locked", session: null });

    render(<BridgeHarness />);

    await waitFor(() => {
      expect(listener).not.toBeNull();
    });

    act(() => {
      listener?.({ event: "scheduled-due-notice", id: 1, payload: { count: 3 } });
    });

    expect(useUiStore.getState().toasts).toEqual([]);

    act(() => {
      useSessionStore.getState().setUnlocked({
        vaultId: "vault-1",
        vaultName: "Main Books",
        filePath: "/tmp/main.finnca",
        baseCurrency: "USD",
        timeoutSeconds: 900,
        accountCount: 4,
        settings: SAMPLE_SETTINGS,
      });
    });

    await waitFor(() => {
      expect(useUiStore.getState().toasts).toEqual([
        expect.objectContaining({ title: "3 scheduled transaction(s) due" }),
      ]);
    });
  });

  it("settings_danger_zone_requires_name_and_passphrase_then_deletes_vault_and_resets_session", async () => {
    const user = userEvent.setup();
    const deleteVaultSpy = vi
      .spyOn(commands, "deleteVault")
      .mockResolvedValueOnce({
        status: "error",
        error: { code: "InvalidPassphrase" },
      })
      .mockResolvedValueOnce({
        status: "ok",
        data: null,
      });
    vi.spyOn(commands, "listVaults").mockResolvedValue({ status: "ok", data: [] });

    queryClient.setQueryData(["sensitive-cache"], [{ amount: 12345 }]);

    render(
      <QueryClientProvider client={queryClient}>
        <SettingsView />
      </QueryClientProvider>,
    );

    await screen.findByText("Accounting & Multi-Currency Reporting");
    await user.click(screen.getByRole("tab", { name: /Security & Vault/i }));

    expect(await screen.findByText("Danger Zone — Delete Active Vault")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Delete Vault" }));

    const dialog = await screen.findByRole("dialog");
    const confirmButton = within(dialog).getByRole("button", { name: "Delete Vault Permanently" });
    expect(confirmButton).toBeDisabled();

    const nameInput = within(dialog).getByLabelText(/Type "Main Books" to confirm/i);
    const passwordInput = within(dialog).getByLabelText(/Master Passphrase/i);

    await user.type(nameInput, "Wrong Name");
    await user.type(passwordInput, "wrong-secret");
    expect(confirmButton).toBeDisabled();

    await user.clear(nameInput);
    await user.type(nameInput, "Main Books");
    expect(confirmButton).toBeEnabled();

    await user.click(confirmButton);
    expect(
      await within(dialog).findByText(
        "Incorrect master passphrase. Please check your entry and try again.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    await user.clear(passwordInput);
    await user.type(passwordInput, "correct-secret");
    await user.click(confirmButton);

    await waitFor(() => {
      expect(deleteVaultSpy).toHaveBeenLastCalledWith("vault-1", "correct-secret", "Main Books");
    });

    await waitFor(() => {
      expect(useSessionStore.getState().status).toBe("register");
    });
    expect(useSessionStore.getState().session).toBeNull();
    expect(queryClient.getQueryData(["sensitive-cache"])).toBeUndefined();
    expect(useUiStore.getState().toasts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          title: "Vault deleted",
        }),
      ]),
    );
  });

  it("manages_tags_views_audit_log_and_exports_date_range_via_ipc", async () => {
    const user = userEvent.setup();
    vi.spyOn(commands, "listRules").mockResolvedValue({ status: "ok", data: [] });
    vi.spyOn(commands, "listAccounts").mockResolvedValue({ status: "ok", data: TEST_ACCOUNTS });
    vi.spyOn(commands, "listCurrencies").mockResolvedValue({
      status: "ok",
      data: TEST_CURRENCIES,
    });
    vi.spyOn(commands, "getSettings").mockResolvedValue({ status: "ok", data: SAMPLE_SETTINGS });
    vi.spyOn(commands, "listTags").mockResolvedValue({
      status: "ok",
      data: [{ id: "tag-ops", name: "ops", colorToken: "accent" }],
    });
    const updateTagSpy = vi.spyOn(commands, "updateTag").mockResolvedValue({
      status: "ok",
      data: { id: "tag-ops", name: "operations", colorToken: "accent" },
    });
    const auditSpy = vi.spyOn(commands, "listAuditLogs").mockResolvedValue({
      status: "ok",
      data: {
        totalCount: 1,
        items: [
          {
            id: "aud-1",
            action: "entry.post",
            entityType: "journal_entry",
            entityId: "je-1",
            summary: "Posted Cloud Infrastructure invoice",
            beforeJson: null,
            afterJson: null,
            reason: null,
            correlationId: null,
            createdAt: "2026-03-10T12:00:00Z",
          },
        ],
      },
    });
    const exportRangeSpy = vi.spyOn(commands, "exportLedgerRange").mockResolvedValue({
      status: "ok",
      data: {
        format: "Csv",
        outputPath: "/tmp/q1.csv",
        entryCount: 4,
      },
    });

    const { unmount } = render(
      <QueryClientProvider client={queryClient}>
        <SettingsView />
      </QueryClientProvider>,
    );

    await user.click(await screen.findByRole("tab", { name: /Tags & Audit/i }));
    expect(await screen.findByText("#ops")).toBeInTheDocument();
    expect(await screen.findByText("Posted Cloud Infrastructure invoice")).toBeInTheDocument();
    expect(auditSpy).toHaveBeenCalledWith(20, 0);

    await user.click(screen.getByRole("button", { name: "Rename" }));
    const renameInput = screen.getByLabelText("Rename tag ops");
    await user.clear(renameInput);
    await user.type(renameInput, "operations");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => {
      expect(updateTagSpy).toHaveBeenCalledWith("tag-ops", "operations", "accent");
    });

    unmount();

    render(
      <QueryClientProvider client={queryClient}>
        <PortabilityPanel />
      </QueryClientProvider>,
    );

    vi.spyOn(commands, "pickSaveFile").mockResolvedValue({
      status: "ok",
      data: "/tmp/q1.csv",
    });

    await user.type(await screen.findByLabelText(/From Date/i), "2026-01-01");
    await user.type(screen.getByLabelText(/To Date/i), "2026-03-31");
    const saveAsButtons = screen.getAllByRole("button", { name: /Save As\.\.\./i });
    await user.click(saveAsButtons[0] as HTMLElement);
    await waitFor(() => {
      expect(screen.getByLabelText(/Destination File Path/i)).toHaveValue("/tmp/q1.csv");
    });
    await user.click(screen.getByRole("button", { name: /^Export$/i }));

    await waitFor(() => {
      expect(exportRangeSpy).toHaveBeenCalledWith(
        "Csv",
        "/tmp/q1.csv",
        "2026-01-01",
        "2026-03-31",
        expect.anything(),
      );
    });
  });

  it("imports_beancount_without_dummy_accounts_preserves_csv_autodetect_options_and_opens_restore_backup", async () => {
    const user = userEvent.setup();
    vi.spyOn(commands, "pickOpenFile").mockResolvedValue({
      status: "ok",
      data: "/tmp/journal.beancount",
    });
    const executeSpy = vi.spyOn(commands, "executeImport").mockResolvedValue({
      status: "ok",
      data: { imported: 2, skippedDuplicates: 0, warnings: [] },
    });
    const previewSpy = vi.spyOn(commands, "previewImport").mockResolvedValue({
      status: "ok",
      data: {
        format: "Csv",
        headers: ["Amount", "Memo", "Posted"],
        totalRows: 1,
        duplicateCount: 0,
        warnings: [],
        rows: [
          {
            rowIndex: 0,
            entryDate: "2026-03-25",
            payee: "Aldi",
            description: "Groceries",
            amountMinor: -123_456,
            currencyCode: "USD",
            suggestedAccountId: null,
            suggestedAccountPath: null,
            suggestedTags: [],
            isDuplicate: false,
            matchedRuleName: null,
          },
        ],
      },
    });

    render(
      <QueryClientProvider client={queryClient}>
        <PortabilityPanel />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(commands.listAccounts).toHaveBeenCalled();
    });

    // CSV auto-detect must preserve dateFormat / decimalSeparator / delimiter without unchecking autoDetect.
    await user.click(screen.getByRole("button", { name: /Browse\.\.\./i }));
    await user.click(screen.getByRole("combobox", { name: "CSV date format" }));
    await user.click(await screen.findByRole("option", { name: "EU / ID (DD/MM/YYYY)" }));
    await user.click(screen.getByRole("combobox", { name: "CSV decimal separator" }));
    await user.click(await screen.findByRole("option", { name: "Comma (1.234,56)" }));
    await user.click(screen.getByRole("combobox", { name: "CSV delimiter" }));
    await user.click(await screen.findByRole("option", { name: "Semicolon (;)" }));

    expect(screen.getByLabelText("Auto-detect from CSV headers")).toBeChecked();

    await user.click(screen.getByRole("button", { name: /Preview Import/i }));
    await waitFor(() => {
      expect(previewSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          format: "Csv",
          csvMapping: expect.objectContaining({
            autoDetectColumns: true,
            dateFormat: "DD/MM/YYYY",
            decimalSeparator: ",",
            delimiter: ";",
            hasHeader: true,
          }),
        }),
      );
    });
    expect((await screen.findAllByText("0: Amount")).length).toBeGreaterThanOrEqual(1);

    // Detected CSV header dropdowns stay visible after selecting a column mapping.
    await user.click(screen.getByRole("combobox", { name: "Amount Col" }));
    await user.click(await screen.findByRole("option", { name: "0: Amount" }));
    expect(screen.getAllByText("0: Amount").length).toBeGreaterThanOrEqual(2);
    expect(screen.getByLabelText("Auto-detect from CSV headers")).not.toBeChecked();

    // Unchecking Has Header disables Auto-detect and falls back to explicit column inputs.
    await user.click(screen.getByLabelText("Has Header"));
    expect(screen.getByLabelText("Auto-detect from CSV headers")).toBeDisabled();
    expect(screen.getByLabelText("Auto-detect from CSV headers")).not.toBeChecked();

    // Switch to Beancount: dummy account pickers disappear and Run Import succeeds without them.
    await user.click(screen.getByRole("button", { name: "Beancount" }));
    expect(screen.queryByLabelText("Source Account")).not.toBeInTheDocument();
    expect(screen.getByText(/Beancount journals are self-contained/i)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Run Import/i }));
    await waitFor(() => {
      expect(executeSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          format: "Beancount",
          sourceAccountId: "",
          fallbackExpenseAccountId: "",
          fallbackIncomeAccountId: "",
        }),
        expect.anything(),
      );
    });

    // Restore / Open Backup button launches Vault Manager directly in "import" view.
    await user.click(screen.getByRole("button", { name: /Restore \/ Open Backup/i }));
    expect(useUiStore.getState().vaultManagerOpen).toBe(true);
    expect(useUiStore.getState().vaultManagerView).toBe("import");
  });

  it("validates_automation_rule_regex_live_and_tests_sample_text_dry_run", async () => {
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={queryClient}>
        <AutomationRulesPanel />
      </QueryClientProvider>,
    );

    await screen.findByText("Cloud Vendors");
    await user.click(screen.getByRole("button", { name: /New Rule/i }));
    const dialog = await screen.findByRole("dialog");

    const patternInput = within(dialog).getByLabelText(/Match Pattern/i);
    await user.type(patternInput, "[[unclosed");
    expect(await within(dialog).findByText("Invalid Regex")).toBeInTheDocument();

    // Lookarounds are rejected client-side to match Rust's linear-time regex crate.
    await user.clear(patternInput);
    await user.type(patternInput, "amazon(?=aws)");
    expect(await within(dialog).findByText("Invalid Regex")).toBeInTheDocument();
    expect(within(dialog).getByText(/Look-around assertions/i)).toBeInTheDocument();

    // Leading Rust inline case flag (?i) is accepted and works in the dry-run tester.
    await user.clear(patternInput);
    await user.type(patternInput, "(?i)hetzner|digitalocean");
    expect(within(dialog).queryByText("Invalid Regex")).not.toBeInTheDocument();
    const sampleInput = within(dialog).getByLabelText("Dry-run sample text");
    await user.type(sampleInput, "HETZNER CLOUD GMBH");
    expect(within(dialog).getByTestId("rule-pattern-test-result")).toHaveTextContent("Match");

    await user.clear(sampleInput);
    await user.type(sampleInput, "Local Bakery");
    expect(within(dialog).getByTestId("rule-pattern-test-result")).toHaveTextContent("No match");
  });

  it("surfaces_per_tab_unsaved_indicators_cross_tab_summary_and_active_tab_reset", async () => {
    const user = userEvent.setup();
    const updateSettingsSpy = vi
      .spyOn(commands, "updateSettings")
      .mockImplementation(async (payload) => ({
        status: "ok",
        data: {
          ...payload,
          lockBeforeDate: payload.lockBeforeDate ?? null,
          defaultEntryMode: payload.defaultEntryMode ?? "Quick",
          density: payload.density ?? "Compact",
          animationLevel: payload.animationLevel ?? "Full",
          privacyModeDefault: payload.privacyModeDefault ?? false,
        },
      }));

    render(
      <QueryClientProvider client={queryClient}>
        <SettingsView />
      </QueryClientProvider>,
    );

    await screen.findByLabelText("Closed-Period Cutoff Date");
    await user.click(screen.getByText("Strict Audit"));

    // Switch to Security tab and toggle Lock on Window Minimize.
    await user.click(screen.getByRole("tab", { name: /Security & Vault/i }));
    const minimizeToggle = await screen.findByRole("switch", {
      name: /Lock on Window Minimize/i,
    });
    await user.click(minimizeToggle);

    // Cross-tab dirty summary warns that both tabs have unsaved changes.
    expect(
      screen.getByText(/Unsaved changes in General & Accounting, Security & Vault/i),
    ).toBeInTheDocument();

    // Saving Security commits ONLY Security fields and preserves General's draft.
    await user.click(screen.getByRole("button", { name: "Save Settings" }));
    await waitFor(() => {
      expect(updateSettingsSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          lockOnMinimize: true,
          accountingPolicy: "FlexiblePersonal",
        }),
      );
    });
    expect(screen.getByText(/Unsaved changes in General & Accounting$/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save Settings" })).toBeDisabled();

    // Switching back to General still shows its unsaved draft and saves it cleanly.
    await user.click(screen.getByRole("tab", { name: /General & Accounting/i }));
    const generalSaveBtn = screen.getByRole("button", { name: "Save Settings" });
    expect(generalSaveBtn).toBeEnabled();
    await user.click(generalSaveBtn);
    await waitFor(() => {
      expect(updateSettingsSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          lockOnMinimize: true,
          accountingPolicy: "StrictAudit",
        }),
      );
    });
  });
});
