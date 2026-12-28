import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AppShell,
  CommandPalette,
  LockCurtain,
  SessionTimeoutBanner,
  Sidebar,
  Statusline,
  Topbar,
} from "@/components/shell";
import { useGlobalShortcuts } from "@/hooks/useGlobalShortcuts";
import { useSessionBridge } from "@/hooks/useSessionBridge";
import {
  type AccountListItem_Serialize,
  commands,
  events,
  type IntegrityReport,
  type LedgerMutated,
  type SessionTimeoutWarning,
  type VaultLocked,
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

const UNLOCKED_SESSION = {
  vaultId: "vault-1",
  vaultName: "Personal Ledger",
  filePath: "/tmp/personal.finnca",
  baseCurrency: "IDR",
  timeoutSeconds: 900,
  accountCount: 6,
  settings: TEST_SETTINGS,
};

function SessionBridgeShell({ children }: { children: ReactNode }) {
  useSessionBridge();
  return (
    <QueryClientProvider client={queryClient}>
      <AppShell>{children}</AppShell>
    </QueryClientProvider>
  );
}

function ShortcutHarness() {
  useGlobalShortcuts();
  return (
    <div>
      <input aria-label="Ledger filter" placeholder="Filter entries" />
      <div contentEditable suppressContentEditableWarning data-testid="rich-note">
        Note
      </div>
    </div>
  );
}

describe("Utilitarian App Shell", () => {
  beforeEach(() => {
    queryClient.clear();
    useSessionStore.setState({
      status: "unlocked",
      session: UNLOCKED_SESSION,
      vaults: [
        {
          id: "vault-1",
          name: "Personal Ledger",
          filePath: "/tmp/personal.finnca",
          createdAt: "2026-01-01T00:00:00Z",
          lastOpenedAt: "2026-01-02T00:00:00Z",
          isActive: true,
          fileExists: true,
        },
      ],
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
  });

  afterEach(() => {
    vi.restoreAllMocks();
    queryClient.clear();
  });

  it("vault_locked_event_clears_query_cache_and_shows_lock_curtain", async () => {
    let lockCallback: ((event: { payload: VaultLocked }) => void) | undefined;

    vi.spyOn(events.vaultLocked, "listen").mockImplementation(async (cb) => {
      lockCallback = cb as (event: { payload: VaultLocked }) => void;
      return () => {};
    });
    vi.spyOn(events.sessionTimeoutWarning, "listen").mockResolvedValue(() => {});
    vi.spyOn(events.ledgerMutated, "listen").mockResolvedValue(() => {});

    queryClient.setQueryData(["sensitive-ledger"], [{ amount: 50000 }]);
    expect(queryClient.getQueryCache().getAll()).toHaveLength(1);

    render(
      <SessionBridgeShell>
        <div data-testid="sensitive-workspace">Confidential Balances</div>
      </SessionBridgeShell>,
    );

    expect(screen.getByTestId("sensitive-workspace")).toBeInTheDocument();

    await waitFor(() => {
      expect(lockCallback).toBeDefined();
    });

    act(() => {
      lockCallback?.({ payload: { reason: "Timeout" } });
    });

    expect(queryClient.getQueryCache().getAll()).toHaveLength(0);
    expect(screen.queryByTestId("sensitive-workspace")).not.toBeInTheDocument();
    expect(useSessionStore.getState().status).toBe("locked");
    expect(useSessionStore.getState().lockReason).toBe("Timeout");
    expect(screen.getByText("Locked automatically after inactivity")).toBeInTheDocument();
  });

  it("statusline_displays_vault_security_and_timeout_warning", () => {
    useSessionStore.getState().setWarningSeconds(25);

    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <Statusline />
      </QueryClientProvider>,
    );

    expect(screen.getByText("AES-256 UNLOCKED")).toBeInTheDocument();
    expect(screen.getByText("BASE: IDR")).toBeInTheDocument();
    expect(screen.getByText("BOOKS: UNVERIFIED")).toBeInTheDocument();
    expect(screen.getByText("ACCOUNTS: 6")).toBeInTheDocument();

    const warningBadge = screen.getByText("LOCK IN 00:25");
    expect(warningBadge).toBeVisible();
    expect(warningBadge.closest("[data-warning='true']")).not.toBeNull();

    useSessionStore.getState().setWarningSeconds(null);
    rerender(
      <QueryClientProvider client={queryClient}>
        <Statusline />
      </QueryClientProvider>,
    );
    expect(screen.getByText("TIMEOUT: 15:00")).toBeInTheDocument();

    useSessionStore.getState().setUnlocked({ ...UNLOCKED_SESSION, timeoutSeconds: 0 });
    rerender(
      <QueryClientProvider client={queryClient}>
        <Statusline />
      </QueryClientProvider>,
    );
    expect(screen.getByText("AUTO-LOCK: OFF")).toBeInTheDocument();
  });

  it("shortcuts_toggle_command_palette_and_privacy_mode", () => {
    render(<ShortcutHarness />);

    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    expect(useUiStore.getState().commandPaletteOpen).toBe(true);

    fireEvent.keyDown(window, { key: "g" });
    fireEvent.keyDown(window, { key: "a" });
    expect(useUiStore.getState().activeRoute).toBe("overview");

    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    expect(useUiStore.getState().commandPaletteOpen).toBe(false);

    fireEvent.keyDown(window, { key: "P", ctrlKey: true, shiftKey: true });
    expect(useUiStore.getState().privacyMode).toBe(true);

    fireEvent.keyDown(window, { key: "b", ctrlKey: true });
    expect(useUiStore.getState().sidebarCollapsed).toBe(true);

    fireEvent.keyDown(window, { key: "g" });
    fireEvent.keyDown(window, { key: "a" });
    expect(useUiStore.getState().activeRoute).toBe("accounts");

    const input = screen.getByLabelText("Ledger filter");
    input.focus();
    fireEvent.keyDown(input, { key: "g" });
    fireEvent.keyDown(input, { key: "r" });
    expect(useUiStore.getState().activeRoute).toBe("accounts");

    // Editable fields keep native text editing: modifier shortcuts must not fire.
    fireEvent.keyDown(input, { key: "k", ctrlKey: true });
    expect(useUiStore.getState().commandPaletteOpen).toBe(false);
    fireEvent.keyDown(input, { key: "b", ctrlKey: true });
    expect(useUiStore.getState().sidebarCollapsed).toBe(true);
    fireEvent.keyDown(input, { key: "P", ctrlKey: true, shiftKey: true });
    expect(useUiStore.getState().privacyMode).toBe(true);
  });

  it("command_palette_filters_and_navigates", async () => {
    const user = userEvent.setup();
    useUiStore.getState().setCommandPaletteOpen(true);

    render(<CommandPalette />);

    const searchInput = screen.getByRole("combobox", { name: "Command search" });
    await waitFor(() => {
      expect(searchInput).toHaveFocus();
    });

    const firstOption = screen.getAllByRole("option")[0];
    expect(firstOption).toHaveAttribute("tabindex", "-1");
    await user.tab();
    expect(searchInput).toHaveFocus();

    await user.type(searchInput, "Accounts");
    await user.keyboard("{Enter}");

    expect(useUiStore.getState().activeRoute).toBe("accounts");
    expect(useUiStore.getState().commandPaletteOpen).toBe(false);
  });

  it("command_palette_suppresses_integrity_audit_toast_if_vault_locks_mid_flight", async () => {
    const user = userEvent.setup();
    let resolveAudit: ((value: { status: "ok"; data: IntegrityReport }) => void) | undefined;

    vi.spyOn(commands, "auditVaultIntegrity").mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveAudit = resolve;
        }),
    );

    useUiStore.getState().setCommandPaletteOpen(true);
    render(<CommandPalette />);

    const searchInput = screen.getByRole("combobox", { name: "Command search" });
    await user.type(searchInput, "Integrity Audit");
    await user.keyboard("{Enter}");

    await waitFor(() => {
      expect(resolveAudit).toBeDefined();
    });

    act(() => {
      useSessionStore.getState().clearSensitiveState("Timeout");
      useUiStore.getState().resetTransientUi();
    });

    await act(async () => {
      resolveAudit?.({
        status: "ok",
        data: {
          cipherOk: true,
          sqliteOk: true,
          trialBalanceOk: true,
          driftCurrencies: [],
          cipherVersion: "4.6.1",
          details: [],
        },
      });
    });

    expect(useUiStore.getState().toasts).toHaveLength(0);
  });

  it("command_palette_runs_integrity_audit_and_pushes_toast", async () => {
    const user = userEvent.setup();
    vi.spyOn(commands, "auditVaultIntegrity").mockResolvedValue({
      status: "ok",
      data: {
        cipherOk: true,
        sqliteOk: true,
        trialBalanceOk: true,
        driftCurrencies: [],
        cipherVersion: "4.6.1",
        details: [],
      },
    });

    useUiStore.getState().setCommandPaletteOpen(true);
    render(<CommandPalette />);

    const searchInput = screen.getByRole("combobox", { name: "Command search" });
    await user.type(searchInput, "Integrity Audit");
    await user.keyboard("{Enter}");

    await waitFor(() => {
      expect(commands.auditVaultIntegrity).toHaveBeenCalledTimes(1);
    });
    expect(useUiStore.getState().toasts).toHaveLength(1);
    expect(useUiStore.getState().toasts[0]?.tone).toBe("positive");
    expect(useUiStore.getState().commandPaletteOpen).toBe(false);
  });

  it("command_palette_flags_trial_balance_drift_with_warning_toast", async () => {
    const user = userEvent.setup();
    vi.spyOn(commands, "auditVaultIntegrity").mockResolvedValue({
      status: "ok",
      data: {
        cipherOk: true,
        sqliteOk: true,
        trialBalanceOk: false,
        driftCurrencies: ["USD"],
        cipherVersion: "4.6.1",
        details: ["trial balance drift for USD: net sum 100 minor units"],
      },
    });

    useUiStore.getState().setCommandPaletteOpen(true);
    render(<CommandPalette />);

    const searchInput = screen.getByRole("combobox", { name: "Command search" });
    await user.type(searchInput, "Integrity Audit");
    await user.keyboard("{Enter}");

    await waitFor(() => {
      expect(commands.auditVaultIntegrity).toHaveBeenCalledTimes(1);
    });
    expect(useUiStore.getState().toasts).toHaveLength(1);
    expect(useUiStore.getState().toasts[0]?.tone).toBe("warning");
    expect(useUiStore.getState().toasts[0]?.description).toContain("USD");
  });

  it("session_timeout_banner_heartbeats_and_locks", async () => {
    const user = userEvent.setup();
    vi.spyOn(commands, "heartbeatActivity").mockResolvedValue({ status: "ok", data: null });
    vi.spyOn(commands, "lockVault").mockResolvedValue({ status: "ok", data: null });

    useSessionStore.getState().setWarningSeconds(18);
    render(<SessionTimeoutBanner />);

    expect(screen.getByText("Session locking in 00:18 due to inactivity")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Stay Unlocked" }));
    expect(commands.heartbeatActivity).toHaveBeenCalledTimes(1);
    expect(useSessionStore.getState().warningSeconds).toBeNull();

    act(() => {
      useSessionStore.getState().setWarningSeconds(10);
    });
    await user.click(screen.getByRole("button", { name: "Lock Now" }));
    expect(commands.lockVault).toHaveBeenCalledTimes(1);
  });

  it("topbar_and_sidebar_navigate_and_collapse_cleanly", async () => {
    const user = userEvent.setup();
    render(
      <div>
        <Topbar />
        <Sidebar />
      </div>,
    );

    await user.click(screen.getByRole("button", { name: /Manage vaults/i }));
    expect(useUiStore.getState().vaultManagerOpen).toBe(true);

    await user.click(screen.getByRole("button", { name: /Ledger/i }));
    expect(useUiStore.getState().activeRoute).toBe("ledger");

    await user.click(screen.getByRole("button", { name: "Collapse sidebar" }));
    expect(useUiStore.getState().sidebarCollapsed).toBe(true);
    expect(screen.getByRole("button", { name: "Expand sidebar" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Toggle privacy mode" }));
    expect(useUiStore.getState().privacyMode).toBe(true);
  });

  it("session_bridge_handles_warning_mutation_events_and_throttled_heartbeats", async () => {
    let warningCallback: ((event: { payload: SessionTimeoutWarning }) => void) | undefined;
    let mutatedCallback: ((event: { payload: LedgerMutated }) => void) | undefined;

    vi.spyOn(events.vaultLocked, "listen").mockResolvedValue(() => {});
    vi.spyOn(events.sessionTimeoutWarning, "listen").mockImplementation(async (cb) => {
      warningCallback = cb as (event: { payload: SessionTimeoutWarning }) => void;
      return () => {};
    });
    vi.spyOn(events.ledgerMutated, "listen").mockImplementation(async (cb) => {
      mutatedCallback = cb as (event: { payload: LedgerMutated }) => void;
      return () => {};
    });

    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries").mockResolvedValue();
    const heartbeatSpy = vi
      .spyOn(commands, "heartbeatActivity")
      .mockResolvedValue({ status: "ok", data: null });
    const nowSpy = vi.spyOn(Date, "now");
    nowSpy.mockReturnValue(10_000);

    render(
      <SessionBridgeShell>
        <div data-testid="workspace-ready">Ready</div>
      </SessionBridgeShell>,
    );

    await waitFor(() => {
      expect(warningCallback).toBeDefined();
      expect(mutatedCallback).toBeDefined();
    });

    act(() => {
      warningCallback?.({ payload: { secondsRemaining: 42 } });
    });
    expect(useSessionStore.getState().warningSeconds).toBe(42);
    expect(screen.getByText("LOCK IN 00:42")).toBeInTheDocument();

    act(() => {
      mutatedCallback?.({ payload: { affectedAccounts: ["Assets:Cash"], mutationKind: "post" } });
    });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["ledger"] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["accounts"] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["reports"] });
    expect(invalidateSpy).not.toHaveBeenCalledWith({ queryKey: ["currencies"] });

    fireEvent.pointerDown(window);
    expect(heartbeatSpy).toHaveBeenCalledTimes(1);
    expect(useSessionStore.getState().warningSeconds).toBeNull();

    nowSpy.mockReturnValue(12_000);
    fireEvent.keyDown(window, { key: "Enter" });
    expect(heartbeatSpy).toHaveBeenCalledTimes(1);

    nowSpy.mockReturnValue(16_000);
    fireEvent.keyDown(window, { key: "Enter" });
    expect(heartbeatSpy).toHaveBeenCalledTimes(2);

    act(() => {
      useSessionStore.getState().clearSensitiveState("Manual");
    });
    act(() => {
      useSessionStore.getState().setUnlocked(UNLOCKED_SESSION);
    });
    nowSpy.mockReturnValue(17_000);
    fireEvent.pointerDown(window);
    expect(heartbeatSpy).toHaveBeenCalledTimes(3);
  });

  it("session_bridge_ignores_events_received_after_unmount_race", async () => {
    let capturedCallback: ((event: { payload: VaultLocked }) => void) | undefined;
    let resolveListen: ((unlisten: () => void) => void) | undefined;
    const unlistenSpy = vi.fn();

    vi.spyOn(events.vaultLocked, "listen").mockImplementation(
      (cb) =>
        new Promise((resolve) => {
          capturedCallback = cb as (event: { payload: VaultLocked }) => void;
          resolveListen = resolve;
        }),
    );
    vi.spyOn(events.sessionTimeoutWarning, "listen").mockResolvedValue(() => {});
    vi.spyOn(events.ledgerMutated, "listen").mockResolvedValue(() => {});

    const { unmount } = render(
      <SessionBridgeShell>
        <div data-testid="workspace-active">Active</div>
      </SessionBridgeShell>,
    );

    unmount();

    await act(async () => {
      resolveListen?.(unlistenSpy);
    });
    expect(unlistenSpy).toHaveBeenCalledTimes(1);

    act(() => {
      capturedCallback?.({ payload: { reason: "Timeout" } });
    });
    expect(useSessionStore.getState().status).toBe("unlocked");
  });

  it("session_bridge_sends_first_heartbeat_at_epoch_zero", () => {
    vi.spyOn(events.vaultLocked, "listen").mockResolvedValue(() => {});
    vi.spyOn(events.sessionTimeoutWarning, "listen").mockResolvedValue(() => {});
    vi.spyOn(events.ledgerMutated, "listen").mockResolvedValue(() => {});
    const heartbeatSpy = vi
      .spyOn(commands, "heartbeatActivity")
      .mockResolvedValue({ status: "ok", data: null });
    vi.spyOn(Date, "now").mockReturnValue(0);

    render(
      <SessionBridgeShell>
        <div>Epoch zero</div>
      </SessionBridgeShell>,
    );

    fireEvent.pointerDown(window);
    expect(heartbeatSpy).toHaveBeenCalledTimes(1);
  });

  it("statusline_shows_privacy_and_unbalanced_indicators_and_lock_curtain_renders_fallback_and_custom_slot", () => {
    useUiStore.getState().setPrivacyMode(true);
    render(
      <QueryClientProvider client={queryClient}>
        <Statusline booksBalanced={false} />
      </QueryClientProvider>,
    );

    expect(screen.getByText("PRIVACY ON")).toBeInTheDocument();
    expect(screen.getByText("BOOKS: DRIFT DETECTED")).toBeInTheDocument();

    const { rerender } = render(<LockCurtain lockReason="Manual" />);
    expect(screen.getByRole("region", { name: "Locked vault screen" })).toBeInTheDocument();
    expect(screen.getByText("Locked manually")).toBeInTheDocument();
    expect(
      screen.getByText("All decrypted ledger memory and cached queries have been wiped."),
    ).toBeInTheDocument();

    rerender(
      <LockCurtain lockReason="Manual">
        <div data-testid="unlock-slot">Passphrase Prompt</div>
      </LockCurtain>,
    );
    expect(screen.getByTestId("unlock-slot")).toBeInTheDocument();
    expect(
      screen.queryByText("All decrypted ledger memory and cached queries have been wiped."),
    ).not.toBeInTheDocument();
  });

  it("shortcut_n_opens_floating_entry_composer_in_place_without_switching_route", () => {
    render(<ShortcutHarness />);

    expect(useUiStore.getState().activeRoute).toBe("overview");

    fireEvent.keyDown(window, { key: "n" });
    expect(useUiStore.getState().activeRoute).toBe("overview");
    expect(useUiStore.getState().entryComposerOpen).toBe(true);
    expect(useUiStore.getState().entryComposerNonce).toBe(1);

    fireEvent.keyDown(window, { key: "N" });
    expect(useUiStore.getState().entryComposerNonce).toBe(1);
    fireEvent.keyDown(window, { key: "g" });
    fireEvent.keyDown(window, { key: "a" });
    expect(useUiStore.getState().activeRoute).toBe("overview");

    useUiStore.getState().closeEntryComposer();
    fireEvent.keyDown(window, { key: "N" });
    expect(useUiStore.getState().entryComposerOpen).toBe(true);
    expect(useUiStore.getState().entryComposerNonce).toBe(2);
    useUiStore.getState().closeEntryComposer();

    fireEvent.keyDown(window, { key: "n", ctrlKey: true });
    fireEvent.keyDown(window, { key: "n", altKey: true });
    fireEvent.keyDown(window, { key: "n", metaKey: true });
    expect(useUiStore.getState().entryComposerNonce).toBe(2);

    fireEvent.keyDown(window, { key: "g" });
    fireEvent.keyDown(window, { key: "n" });
    expect(useUiStore.getState().entryComposerNonce).toBe(2);

    useUiStore.getState().setCommandPaletteOpen(true);
    fireEvent.keyDown(window, { key: "n" });
    expect(useUiStore.getState().entryComposerNonce).toBe(2);
    useUiStore.getState().setCommandPaletteOpen(false);

    useUiStore.getState().setVaultManagerOpen(true);
    fireEvent.keyDown(window, { key: "n" });
    expect(useUiStore.getState().entryComposerNonce).toBe(2);
    useUiStore.getState().setVaultManagerOpen(false);

    const input = screen.getByLabelText("Ledger filter");
    input.focus();
    fireEvent.keyDown(input, { key: "n" });
    expect(useUiStore.getState().entryComposerNonce).toBe(2);

    const editable = screen.getByTestId("rich-note");
    editable.focus();
    fireEvent.keyDown(editable, { key: "n" });
    expect(useUiStore.getState().entryComposerNonce).toBe(2);

    const modal = document.createElement("div");
    modal.setAttribute("role", "dialog");
    document.body.appendChild(modal);
    try {
      (document.activeElement as HTMLElement | null)?.blur?.();
      fireEvent.keyDown(window, { key: "n" });
      expect(useUiStore.getState().entryComposerNonce).toBe(2);
    } finally {
      modal.remove();
    }
  });

  it("topbar_omits_new_entry_button_and_statusline_live_telemetry", async () => {
    const liveAccounts: AccountListItem_Serialize[] = Array.from({ length: 9 }, (_, index) => ({
      id: `acc-${index}`,
      path: `Assets:Bank:Acct${index}`,
      accountType: "Asset",
      currencyCode: "IDR",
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
      postingCount: 0,
      lastActivityDate: null,
    }));

    const telemetrySpy = vi.spyOn(commands, "getVaultTelemetry").mockResolvedValue({
      status: "ok",
      data: {
        booksBalanced: false,
        driftCurrencies: ["USD"],
        accountCount: liveAccounts.length,
        dueScheduledCount: 0,
        entryCount: 0,
      },
    });

    render(
      <QueryClientProvider client={queryClient}>
        <Topbar />
        <Statusline />
      </QueryClientProvider>,
    );

    expect(screen.queryByRole("button", { name: "New Journal Entry" })).not.toBeInTheDocument();

    expect(await screen.findByText("ACCOUNTS: 9")).toBeInTheDocument();
    expect(await screen.findByText("BOOKS: DRIFT DETECTED")).toBeInTheDocument();

    telemetrySpy.mockResolvedValue({
      status: "ok",
      data: {
        booksBalanced: true,
        driftCurrencies: [],
        accountCount: liveAccounts.length,
        dueScheduledCount: 0,
        entryCount: 0,
      },
    });

    await act(async () => {
      await queryClient.invalidateQueries();
    });

    expect(await screen.findByText("BOOKS: BALANCED")).toBeInTheDocument();
  });

  it("command_palette_triggers_new_journal_entry_and_create_account", async () => {
    const user = userEvent.setup();

    useUiStore.getState().setCommandPaletteOpen(true);
    const { rerender } = render(<CommandPalette />);

    const searchInput = screen.getByRole("combobox", { name: "Command search" });
    await user.type(searchInput, "New Journal Entry");
    await user.keyboard("{Enter}");

    expect(useUiStore.getState().activeRoute).toBe("overview");
    expect(useUiStore.getState().entryComposerOpen).toBe(true);
    expect(useUiStore.getState().entryComposerNonce).toBe(1);
    expect(useUiStore.getState().commandPaletteOpen).toBe(false);
    useUiStore.getState().closeEntryComposer();

    useUiStore.getState().setCommandPaletteOpen(true);
    rerender(<CommandPalette />);

    const nextSearchInput = screen.getByRole("combobox", { name: "Command search" });
    await user.type(nextSearchInput, "Create Account");
    await user.keyboard("{Enter}");

    expect(useUiStore.getState().activeRoute).toBe("accounts");
    expect(useUiStore.getState().createAccountRequestNonce).toBe(1);
    expect(useUiStore.getState().commandPaletteOpen).toBe(false);
  });

  it("sidebar_collapse_preserves_mounted_nav_buttons_without_remounting", async () => {
    const user = userEvent.setup();
    render(<Sidebar />);

    const overviewButtonBefore = screen.getByRole("button", { name: "Overview" });
    const collapseButton = screen.getByRole("button", { name: "Collapse sidebar" });

    await user.click(collapseButton);
    expect(useUiStore.getState().sidebarCollapsed).toBe(true);

    const overviewButtonAfter = screen.getByRole("button", { name: "Overview" });
    expect(overviewButtonAfter).toBe(overviewButtonBefore);
  });

  it("session_bridge_locks_ui_on_vault_locked_heartbeat_or_query_error", async () => {
    vi.spyOn(events.vaultLocked, "listen").mockResolvedValue(() => {});
    vi.spyOn(events.sessionTimeoutWarning, "listen").mockResolvedValue(() => {});
    vi.spyOn(events.ledgerMutated, "listen").mockResolvedValue(() => {});

    const heartbeatSpy = vi
      .spyOn(commands, "heartbeatActivity")
      .mockResolvedValueOnce({ status: "ok", data: null })
      .mockResolvedValueOnce({ status: "error", error: { code: "VaultLocked" } });
    const nowSpy = vi.spyOn(Date, "now");
    nowSpy.mockReturnValue(20_000);

    render(
      <SessionBridgeShell>
        <div data-testid="active-workspace">Active</div>
      </SessionBridgeShell>,
    );

    // Wheel scrolling registers user activity.
    fireEvent.wheel(window);
    expect(heartbeatSpy).toHaveBeenCalledTimes(1);
    expect(useSessionStore.getState().status).toBe("unlocked");

    // When backend heartbeat reports VaultLocked, frontend immediately locks and clears cache.
    nowSpy.mockReturnValue(26_000);
    fireEvent.pointerMove(window);
    await waitFor(() => {
      expect(useSessionStore.getState().status).toBe("locked");
    });
    expect(useSessionStore.getState().lockReason).toBe("Timeout");

    // Re-unlock and verify any QueryCache VaultLocked error also immediately locks UI.
    act(() => {
      useSessionStore.getState().setUnlocked(UNLOCKED_SESSION);
    });
    await queryClient
      .fetchQuery({
        queryKey: ["reports", "lock-sync-test"],
        queryFn: async () => {
          throw new Error("Vault is locked. Unlock the vault to continue.");
        },
      })
      .catch(() => {});

    expect(useSessionStore.getState().status).toBe("locked");
    expect(useSessionStore.getState().lockReason).toBe("Timeout");
  });

  it("timeout_banner_survives_passive_pointermove_and_modals_suppress_sidebar_privacy_shortcuts", async () => {
    vi.spyOn(events.vaultLocked, "listen").mockResolvedValue(() => {});
    vi.spyOn(events.sessionTimeoutWarning, "listen").mockResolvedValue(() => {});
    vi.spyOn(events.ledgerMutated, "listen").mockResolvedValue(() => {});
    const heartbeatSpy = vi
      .spyOn(commands, "heartbeatActivity")
      .mockResolvedValue({ status: "ok", data: null });

    const { unmount } = render(
      <SessionBridgeShell>
        <div>Workspace</div>
      </SessionBridgeShell>,
    );

    act(() => {
      useSessionStore.getState().setWarningSeconds(15);
    });
    expect(screen.getByText(/Session locking in 00:15/i)).toBeInTheDocument();

    // Moving the pointer toward "Lock Now" must not send a heartbeat or collapse the banner.
    fireEvent.pointerMove(window);
    expect(heartbeatSpy).not.toHaveBeenCalled();
    expect(useSessionStore.getState().warningSeconds).toBe(15);
    expect(screen.getByText(/Session locking in 00:15/i)).toBeInTheDocument();

    unmount();

    // Open modal dialog must suppress Ctrl+B and Ctrl+Shift+P background shortcuts.
    useUiStore.setState({ sidebarCollapsed: false, privacyMode: false });
    render(
      <>
        <ShortcutHarness />
        <div role="dialog" aria-label="Test Modal">
          Modal content
        </div>
      </>,
    );

    fireEvent.keyDown(window, { key: "b", ctrlKey: true });
    fireEvent.keyDown(window, { key: "P", ctrlKey: true, shiftKey: true });
    expect(useUiStore.getState().sidebarCollapsed).toBe(false);
    expect(useUiStore.getState().privacyMode).toBe(false);
  });
});
