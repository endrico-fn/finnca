import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "@/App";
import { evaluatePasswordStrength } from "@/features/auth/passwordStrength";
import { VaultGate } from "@/features/auth/VaultGate";
import { VaultManagerModal } from "@/features/auth/VaultManagerModal";
import {
  type CurrencyDef,
  commands,
  events,
  type VaultLocked,
  type VaultSessionInfo_Serialize,
  type VaultSettings_Serialize,
  type VaultSummary_Serialize,
} from "@/lib/bindings";
import { queryClient } from "@/lib/queryClient";
import { useSessionStore } from "@/stores/sessionStore";
import { useUiStore } from "@/stores/uiStore";

const TEST_CURRENCIES: CurrencyDef[] = [
  { code: "IDR", name: "Indonesian Rupiah", symbol: "Rp", exponent: 0, isCustom: false },
  { code: "USD", name: "US Dollar", symbol: "$", exponent: 2, isCustom: false },
  { code: "EUR", name: "Euro", symbol: "€", exponent: 2, isCustom: false },
];

const ACTIVE_VAULT: VaultSummary_Serialize = {
  id: "vault-personal",
  name: "Personal",
  filePath: "/home/user/.local/share/finnca/vaults/personal.finnca",
  createdAt: "2026-01-01T00:00:00Z",
  lastOpenedAt: "2026-01-10T08:30:00Z",
  isActive: true,
  fileExists: true,
};

const SECONDARY_VAULT: VaultSummary_Serialize = {
  id: "vault-studio",
  name: "Studio",
  filePath: "/home/user/.local/share/finnca/vaults/studio.finnca",
  createdAt: "2026-01-05T00:00:00Z",
  lastOpenedAt: null,
  isActive: false,
  fileExists: true,
};

function makeSettings(overrides?: Partial<VaultSettings_Serialize>): VaultSettings_Serialize {
  return {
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
    ...overrides,
  };
}

function stubTauriEventListeners() {
  vi.spyOn(events.vaultLocked, "listen").mockResolvedValue(() => {});
  vi.spyOn(events.sessionTimeoutWarning, "listen").mockResolvedValue(() => {});
  vi.spyOn(events.ledgerMutated, "listen").mockResolvedValue(() => {});
}

describe("VaultGate, Auth Flows, VaultManagerModal & Settings", () => {
  const originalHasPointerCapture = Element.prototype.hasPointerCapture;
  const originalReleasePointerCapture = Element.prototype.releasePointerCapture;
  const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
  const originalWindowScrollTo = window.scrollTo;

  beforeEach(() => {
    queryClient.clear();
    document.documentElement.removeAttribute("data-motion");

    Element.prototype.hasPointerCapture = () => false;
    Element.prototype.releasePointerCapture = () => {};
    HTMLElement.prototype.scrollIntoView = () => {};
    window.scrollTo = () => {};

    useSessionStore.setState({
      status: "booting",
      session: null,
      vaults: [],
      activeVaultId: null,
      warningSeconds: null,
      lockReason: null,
    });
    useUiStore.setState({
      activeRoute: "overview",
      sidebarCollapsed: false,
      privacyMode: false,
      commandPaletteOpen: false,
      vaultManagerOpen: false,
      toasts: [],
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    queryClient.clear();
    document.documentElement.removeAttribute("data-motion");

    Element.prototype.hasPointerCapture = originalHasPointerCapture;
    Element.prototype.releasePointerCapture = originalReleasePointerCapture;
    HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
    window.scrollTo = originalWindowScrollTo;
  });

  it("first_run_mounts_register_vault_and_loads_currencies_from_ipc", async () => {
    const user = userEvent.setup();
    stubTauriEventListeners();

    const createdSession: VaultSessionInfo_Serialize = {
      vaultId: "vault-new",
      vaultName: "Studio Books",
      filePath: "/tmp/studio-books.finnca",
      baseCurrency: "IDR",
      timeoutSeconds: 900,
      accountCount: 29,
      settings: makeSettings({ baseCurrency: "IDR" }),
    };

    const listVaultsSpy = vi
      .spyOn(commands, "listVaults")
      .mockResolvedValueOnce({ status: "ok", data: [] })
      .mockResolvedValueOnce({
        status: "ok",
        data: [
          {
            id: "vault-new",
            name: "Studio Books",
            filePath: "/tmp/studio-books.finnca",
            createdAt: "2026-01-12T00:00:00Z",
            lastOpenedAt: "2026-01-12T00:00:00Z",
            isActive: true,
            fileExists: true,
          },
        ],
      });
    const listCurrenciesSpy = vi
      .spyOn(commands, "listCurrencies")
      .mockResolvedValue({ status: "ok", data: TEST_CURRENCIES });
    const createVaultSpy = vi
      .spyOn(commands, "createVault")
      .mockResolvedValue({ status: "ok", data: createdSession });
    vi.spyOn(commands, "getSettings").mockResolvedValue({
      status: "ok",
      data: makeSettings({ baseCurrency: "IDR" }),
    });

    render(<App />);

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Create Encrypted Vault" })).toBeInTheDocument();
    });
    expect(listVaultsSpy).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      expect(listCurrenciesSpy).toHaveBeenCalled();
    });

    await user.type(screen.getByLabelText(/Vault Name/i), "Studio Books");
    await user.type(screen.getByLabelText(/^Master Password/i), "StrongVault!2026");
    await user.type(screen.getByLabelText(/^Confirm Password/i), "MismatchVault!2026");

    await user.click(screen.getByRole("button", { name: "Primary Currency" }));
    await user.click(screen.getByRole("option", { name: /Indonesian Rupiah/i }));

    await user.click(screen.getByRole("button", { name: "Create Encrypted Vault" }));

    expect(screen.getByText(/Passwords do not match/i)).toBeInTheDocument();
    expect(createVaultSpy).not.toHaveBeenCalled();

    const confirmInput = screen.getByLabelText(/^Confirm Password/i);
    await user.clear(confirmInput);
    await user.type(confirmInput, "StrongVault!2026");

    await user.click(screen.getByRole("button", { name: "Create Encrypted Vault" }));

    await waitFor(() => {
      expect(createVaultSpy).toHaveBeenCalledWith({
        name: "Studio Books",
        password: "StrongVault!2026",
        confirmPassword: "StrongVault!2026",
        baseCurrency: "IDR",
        template: "StandardUniversal",
        customDir: null,
      });
    });

    await waitFor(() => {
      expect(screen.getByText("AES-256 UNLOCKED")).toBeInTheDocument();
    });
    expect(screen.getByText("BASE: IDR")).toBeInTheDocument();
  });

  it("returning_user_mounts_unlock_vault_and_shows_invalid_passphrase_error", async () => {
    const user = userEvent.setup();
    vi.spyOn(commands, "listVaults").mockResolvedValue({ status: "ok", data: [ACTIVE_VAULT] });
    const unlockSpy = vi
      .spyOn(commands, "unlockVault")
      .mockResolvedValue({ status: "error", error: { code: "InvalidPassphrase" } });

    render(<App />);

    const passwordInput = await screen.findByLabelText(/Master Passphrase/i);
    await waitFor(() => {
      expect(passwordInput).toHaveFocus();
    });

    await user.type(passwordInput, "wrong-passphrase{Enter}");

    await waitFor(() => {
      expect(unlockSpy).toHaveBeenCalledWith(ACTIVE_VAULT.id, "wrong-passphrase");
    });
    expect(screen.getByRole("alert")).toHaveTextContent(/Invalid master passphrase/i);
  });

  it("vault_manager_delete_requires_password_and_exact_name_match", async () => {
    const user = userEvent.setup();
    vi.spyOn(commands, "listVaults").mockResolvedValue({ status: "ok", data: [ACTIVE_VAULT] });
    const deleteSpy = vi.spyOn(commands, "deleteVault").mockResolvedValue({
      status: "ok",
      data: null,
    });

    useSessionStore.setState({
      status: "locked",
      vaults: [ACTIVE_VAULT],
      activeVaultId: ACTIVE_VAULT.id,
      session: null,
      warningSeconds: null,
      lockReason: null,
    });
    useUiStore.setState({ vaultManagerOpen: true });

    render(
      <QueryClientProvider client={queryClient}>
        <VaultManagerModal />
      </QueryClientProvider>,
    );

    await user.click(screen.getByRole("button", { name: `Delete ${ACTIVE_VAULT.name}` }));

    const deletePermanentlyButton = screen.getByRole("button", { name: "Delete Permanently" });
    expect(deletePermanentlyButton).toBeDisabled();

    const passwordInput = screen.getByLabelText(/Master Password/i);
    const confirmNameInput = screen.getByLabelText(/Confirm Vault Name/i);

    await user.type(passwordInput, "correct-horse-99");
    expect(deletePermanentlyButton).toBeDisabled();

    await user.type(confirmNameInput, "personal");
    expect(deletePermanentlyButton).toBeDisabled();

    await user.clear(confirmNameInput);
    await user.type(confirmNameInput, "Personal");
    expect(deletePermanentlyButton).toBeEnabled();

    await user.click(deletePermanentlyButton);

    await waitFor(() => {
      expect(deleteSpy).toHaveBeenCalledWith(ACTIVE_VAULT.id, "correct-horse-99", "Personal");
    });
  });

  it("successful_unlock_mounts_workspace_and_settings_update_persists", async () => {
    const user = userEvent.setup();
    stubTauriEventListeners();

    const unlockedSession: VaultSessionInfo_Serialize = {
      vaultId: ACTIVE_VAULT.id,
      vaultName: ACTIVE_VAULT.name,
      filePath: ACTIVE_VAULT.filePath,
      baseCurrency: "USD",
      timeoutSeconds: 900,
      accountCount: 6,
      settings: makeSettings({ baseCurrency: "USD" }),
    };

    const initialSettings = makeSettings({
      baseCurrency: "USD",
      accountingPolicy: "FlexiblePersonal",
      timeoutSeconds: 900,
    });

    vi.spyOn(commands, "listVaults").mockResolvedValue({ status: "ok", data: [ACTIVE_VAULT] });
    vi.spyOn(commands, "listCurrencies").mockResolvedValue({
      status: "ok",
      data: TEST_CURRENCIES,
    });
    vi.spyOn(commands, "unlockVault").mockResolvedValue({ status: "ok", data: unlockedSession });
    vi.spyOn(commands, "getSettings").mockResolvedValue({ status: "ok", data: initialSettings });
    const updateSettingsSpy = vi
      .spyOn(commands, "updateSettings")
      .mockImplementation(async (payload) => ({
        status: "ok",
        data: makeSettings({
          ...payload,
          lockBeforeDate: payload.lockBeforeDate ?? null,
          defaultEntryMode: payload.defaultEntryMode ?? "Quick",
          density: payload.density ?? "Compact",
          animationLevel: payload.animationLevel ?? "Full",
          privacyModeDefault: payload.privacyModeDefault ?? false,
        }),
      }));

    render(<App />);

    const passwordInput = await screen.findByLabelText(/Master Passphrase/i);
    await user.type(passwordInput, "valid-master-passphrase");
    await user.click(screen.getByRole("button", { name: "Unlock Vault" }));

    await waitFor(() => {
      expect(screen.getByText("AES-256 UNLOCKED")).toBeInTheDocument();
    });
    expect(screen.getByText("BASE: USD")).toBeInTheDocument();
    expect(screen.getByText("TIMEOUT: 15:00")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Settings" }));

    await waitFor(
      () => {
        expect(screen.getByRole("heading", { name: "Settings" })).toBeInTheDocument();
      },
      { timeout: 5_000 },
    );

    await user.click(screen.getByRole("radio", { name: /Strict Audit/i }));
    await user.click(screen.getByRole("button", { name: "Save Settings" }));

    await waitFor(() => {
      expect(updateSettingsSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          baseCurrency: "USD",
          accountingPolicy: "StrictAudit",
        }),
      );
    });

    await user.click(screen.getByRole("tab", { name: /Security & Vault/i }));
    await user.click(screen.getByRole("combobox", { name: "Session Timeout" }));
    await user.click(screen.getByRole("option", { name: "5 minutes" }));

    await user.click(screen.getByRole("button", { name: "Save Settings" }));

    await waitFor(() => {
      expect(updateSettingsSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          baseCurrency: "USD",
          accountingPolicy: "StrictAudit",
          timeoutSeconds: 300,
        }),
      );
    });

    expect(screen.getByText(/TIMEOUT: 0[45]:\d{2}/)).toBeInTheDocument();
  });

  it("password_strength_evaluates_length_diversity_and_repetitions", () => {
    expect(evaluatePasswordStrength("short").label).toBe("Too Short");
    expect(evaluatePasswordStrength("short").score).toBe(0);
    expect(evaluatePasswordStrength("aaaaaaaaaaaa").score).toBeLessThanOrEqual(1);
    expect(evaluatePasswordStrength("abcdefgh").label).toBe("Weak");
    expect(evaluatePasswordStrength("AlphaBeta12").score).toBeGreaterThanOrEqual(2);
    expect(evaluatePasswordStrength("Correct-Horse-99!Battery").label).toBe("Very Strong");
  });

  it("vault_manager_switches_vaults_and_registers_existing_file", async () => {
    const user = userEvent.setup();
    vi.spyOn(commands, "listVaults").mockResolvedValue({
      status: "ok",
      data: [ACTIVE_VAULT, SECONDARY_VAULT],
    });
    const switchSpy = vi.spyOn(commands, "switchVault").mockResolvedValue({
      status: "ok",
      data: { ...SECONDARY_VAULT, isActive: true },
    });
    const registerSpy = vi.spyOn(commands, "registerExistingVault").mockResolvedValue({
      status: "ok",
      data: {
        vaultId: "vault-imported",
        vaultName: "Archive",
        filePath: "/tmp/archive.finnca",
        baseCurrency: "EUR",
        timeoutSeconds: 900,
        accountCount: 6,
        settings: makeSettings({ baseCurrency: "EUR" }),
      },
    });
    const pickOpenSpy = vi.spyOn(commands, "pickOpenFile").mockResolvedValue({
      status: "ok",
      data: "/tmp/archive.finnca",
    });

    useSessionStore.setState({
      status: "locked",
      vaults: [ACTIVE_VAULT, SECONDARY_VAULT],
      activeVaultId: ACTIVE_VAULT.id,
      session: null,
      warningSeconds: null,
      lockReason: null,
    });
    useUiStore.setState({ vaultManagerOpen: true });

    render(
      <QueryClientProvider client={queryClient}>
        <VaultManagerModal />
      </QueryClientProvider>,
    );

    await user.click(screen.getByRole("button", { name: `Switch to ${SECONDARY_VAULT.name}` }));
    await waitFor(() => {
      expect(switchSpy).toHaveBeenCalledWith(SECONDARY_VAULT.id);
    });

    act(() => {
      useUiStore.setState({ vaultManagerOpen: true });
    });
    await user.click(await screen.findByRole("button", { name: "Open Existing .finnca" }));

    await user.click(screen.getByRole("button", { name: /Browse/i }));
    await waitFor(() => {
      expect(pickOpenSpy).toHaveBeenCalledWith({
        title: "Open Finnca Vault",
        defaultName: null,
        filters: [{ name: "Finnca Vault", extensions: ["finnca"] }],
      });
    });
    expect(screen.getByLabelText(/Vault File Path/i)).toHaveValue("/tmp/archive.finnca");
    expect(screen.getByLabelText(/Display Name/i)).toHaveValue("archive");
    await user.clear(screen.getByLabelText(/Display Name/i));
    await user.type(screen.getByLabelText(/Display Name/i), "Archive");
    await user.type(screen.getByLabelText(/Master Password/i), "archive-passphrase-1");
    await user.click(screen.getByRole("button", { name: "Open & Unlock Vault" }));

    await waitFor(() => {
      expect(registerSpy).toHaveBeenCalledWith(
        "Archive",
        "/tmp/archive.finnca",
        "archive-passphrase-1",
      );
    });
  });

  it("settings_rekey_and_integrity_audit_execute_via_ipc", async () => {
    const user = userEvent.setup();
    stubTauriEventListeners();

    vi.spyOn(commands, "listVaults").mockResolvedValue({ status: "ok", data: [ACTIVE_VAULT] });
    vi.spyOn(commands, "listCurrencies").mockResolvedValue({
      status: "ok",
      data: TEST_CURRENCIES,
    });
    vi.spyOn(commands, "unlockVault").mockResolvedValue({
      status: "ok",
      data: {
        vaultId: ACTIVE_VAULT.id,
        vaultName: ACTIVE_VAULT.name,
        filePath: ACTIVE_VAULT.filePath,
        baseCurrency: "USD",
        timeoutSeconds: 900,
        accountCount: 6,
        settings: makeSettings(),
      },
    });
    vi.spyOn(commands, "getSettings").mockResolvedValue({
      status: "ok",
      data: makeSettings(),
    });
    const rekeySpy = vi.spyOn(commands, "rekeyVault").mockResolvedValue({
      status: "ok",
      data: null,
    });
    const auditSpy = vi.spyOn(commands, "auditVaultIntegrity").mockResolvedValue({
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

    render(<App />);

    await user.type(await screen.findByLabelText(/Master Passphrase/i), "old-passphrase");
    await user.click(screen.getByRole("button", { name: "Unlock Vault" }));
    await waitFor(() => {
      expect(screen.getByText("AES-256 UNLOCKED")).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "Settings" }));
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Settings" })).toBeInTheDocument();
    });

    await user.click(screen.getByRole("tab", { name: /Security & Vault/i }));
    await user.click(screen.getByRole("button", { name: "Run Integrity Audit" }));
    await waitFor(() => {
      expect(auditSpy).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByText(/CIPHER OK/i)).toBeInTheDocument();
    expect(screen.getByText(/SQLITE OK/i)).toBeInTheDocument();
    expect(screen.getByText(/TRIAL BALANCE OK/i)).toBeInTheDocument();

    await user.type(screen.getByLabelText(/Current Password/i), "old-passphrase");
    await user.type(screen.getByLabelText(/^New Password/i), "New-Strong-Pass!2026");
    await user.type(screen.getByLabelText(/Confirm New Password/i), "New-Strong-Pass!2026");
    await user.click(screen.getByRole("button", { name: "Update Master Password" }));

    await waitFor(() => {
      expect(rekeySpy).toHaveBeenCalledWith(
        "old-passphrase",
        "New-Strong-Pass!2026",
        "New-Strong-Pass!2026",
      );
    });
  });

  it("unlock_vault_restores_focus_after_failed_button_click_submit", async () => {
    const user = userEvent.setup();
    vi.spyOn(commands, "listVaults").mockResolvedValue({ status: "ok", data: [ACTIVE_VAULT] });

    let resolveUnlock:
      | ((value: { status: "error"; error: { code: "InvalidPassphrase" } }) => void)
      | undefined;
    vi.spyOn(commands, "unlockVault").mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveUnlock = resolve;
        }),
    );

    render(<App />);

    const passwordInput = await screen.findByLabelText(/Master Passphrase/i);
    await user.type(passwordInput, "wrong-by-click");
    await user.click(screen.getByRole("button", { name: "Unlock Vault" }));

    await waitFor(() => {
      expect(resolveUnlock).toBeDefined();
      expect(passwordInput).toBeDisabled();
    });

    await act(async () => {
      resolveUnlock?.({ status: "error", error: { code: "InvalidPassphrase" } });
    });

    expect(screen.getByRole("alert")).toHaveTextContent(/Invalid master passphrase/i);
    await waitFor(() => {
      expect(passwordInput).toBeEnabled();
      expect(passwordInput).toHaveFocus();
    });
  });

  it("create_new_vault_from_unlocked_stays_on_register_despite_late_vault_locked_event", async () => {
    const user = userEvent.setup();
    let vaultLockedCallback: ((event: { payload: VaultLocked }) => void) | undefined;

    vi.spyOn(events.vaultLocked, "listen").mockImplementation(async (cb) => {
      vaultLockedCallback = cb as (event: { payload: VaultLocked }) => void;
      return () => {};
    });
    vi.spyOn(events.sessionTimeoutWarning, "listen").mockResolvedValue(() => {});
    vi.spyOn(events.ledgerMutated, "listen").mockResolvedValue(() => {});

    vi.spyOn(commands, "listVaults").mockResolvedValue({ status: "ok", data: [ACTIVE_VAULT] });
    vi.spyOn(commands, "listCurrencies").mockResolvedValue({
      status: "ok",
      data: TEST_CURRENCIES,
    });
    vi.spyOn(commands, "unlockVault").mockResolvedValue({
      status: "ok",
      data: {
        vaultId: ACTIVE_VAULT.id,
        vaultName: ACTIVE_VAULT.name,
        filePath: ACTIVE_VAULT.filePath,
        baseCurrency: "USD",
        timeoutSeconds: 900,
        accountCount: 6,
        settings: makeSettings(),
      },
    });
    vi.spyOn(commands, "getSettings").mockResolvedValue({
      status: "ok",
      data: makeSettings(),
    });
    const lockSpy = vi.spyOn(commands, "lockVault").mockResolvedValue({
      status: "ok",
      data: null,
    });

    render(<App />);

    await user.type(await screen.findByLabelText(/Master Passphrase/i), "valid-master-passphrase");
    await user.click(screen.getByRole("button", { name: "Unlock Vault" }));

    await waitFor(() => {
      expect(screen.getByText("AES-256 UNLOCKED")).toBeInTheDocument();
      expect(vaultLockedCallback).toBeDefined();
    });

    await user.click(screen.getByRole("button", { name: "Manage vaults" }));
    await user.click(screen.getByRole("button", { name: "Create New Vault" }));

    await waitFor(() => {
      expect(lockSpy).toHaveBeenCalledTimes(1);
      expect(screen.getByRole("heading", { name: "Create Encrypted Vault" })).toBeInTheDocument();
    });
    expect(useSessionStore.getState().status).toBe("register");

    act(() => {
      vaultLockedCallback?.({ payload: { reason: "Manual" } });
      useSessionStore.getState().clearSensitiveState("Manual");
    });

    expect(useSessionStore.getState().status).toBe("register");
    expect(useSessionStore.getState().session).toBeNull();
    expect(screen.getByRole("heading", { name: "Create Encrypted Vault" })).toBeInTheDocument();
  });

  it("unlock_resets_privacy_mode_when_vault_privacy_default_is_false", async () => {
    const user = userEvent.setup();
    stubTauriEventListeners();

    useUiStore.setState({ privacyMode: true });
    queryClient.setQueryData(["pre-unlock-cache"], { stale: true });

    vi.spyOn(commands, "listVaults").mockResolvedValue({ status: "ok", data: [ACTIVE_VAULT] });
    vi.spyOn(commands, "unlockVault").mockResolvedValue({
      status: "ok",
      data: {
        vaultId: ACTIVE_VAULT.id,
        vaultName: ACTIVE_VAULT.name,
        filePath: ACTIVE_VAULT.filePath,
        baseCurrency: "USD",
        timeoutSeconds: 900,
        accountCount: 6,
        settings: makeSettings(),
      },
    });
    vi.spyOn(commands, "getSettings").mockResolvedValue({
      status: "ok",
      data: makeSettings({ privacyModeDefault: false }),
    });

    render(<App />);

    await user.type(await screen.findByLabelText(/Master Passphrase/i), "valid-master-passphrase");
    await user.click(screen.getByRole("button", { name: "Unlock Vault" }));

    await waitFor(() => {
      expect(screen.getByText("AES-256 UNLOCKED")).toBeInTheDocument();
      expect(useUiStore.getState().privacyMode).toBe(false);
    });

    expect(queryClient.getQueryData(["pre-unlock-cache"])).toBeUndefined();
    expect(screen.queryByText("PRIVACY ON")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Toggle privacy mode" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
  });

  it("vault_manager_back_to_vault_list_clears_import_password", async () => {
    const user = userEvent.setup();
    vi.spyOn(commands, "listVaults").mockResolvedValue({ status: "ok", data: [ACTIVE_VAULT] });

    useSessionStore.setState({
      status: "locked",
      vaults: [ACTIVE_VAULT],
      activeVaultId: ACTIVE_VAULT.id,
      session: null,
      warningSeconds: null,
      lockReason: null,
    });
    useUiStore.setState({ vaultManagerOpen: true });

    render(
      <QueryClientProvider client={queryClient}>
        <VaultManagerModal />
      </QueryClientProvider>,
    );

    await user.click(screen.getByRole("button", { name: "Open Existing .finnca" }));

    const importPasswordInput = screen.getByLabelText(/Master Password/i);
    await user.type(importPasswordInput, "ephemeral-import-secret");
    expect(importPasswordInput).toHaveValue("ephemeral-import-secret");

    await user.click(screen.getByRole("button", { name: "Back to Vault List" }));
    expect(screen.getByRole("button", { name: "Open Existing .finnca" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Open Existing .finnca" }));
    expect(screen.getByLabelText(/Master Password/i)).toHaveValue("");
  });

  it("direct_vault_switch_while_unlocked_remounts_settings_view_without_stale_draft", async () => {
    const user = userEvent.setup();
    stubTauriEventListeners();

    const importedVaultSummary: VaultSummary_Serialize = {
      id: "vault-imported",
      name: "Archive",
      filePath: "/tmp/archive.finnca",
      createdAt: "2026-01-12T00:00:00Z",
      lastOpenedAt: "2026-01-12T00:00:00Z",
      isActive: true,
      fileExists: true,
    };

    let currentVaults: VaultSummary_Serialize[] = [ACTIVE_VAULT];
    vi.spyOn(commands, "listVaults").mockImplementation(async () => ({
      status: "ok",
      data: currentVaults,
    }));
    vi.spyOn(commands, "listCurrencies").mockResolvedValue({
      status: "ok",
      data: TEST_CURRENCIES,
    });
    vi.spyOn(commands, "unlockVault").mockResolvedValue({
      status: "ok",
      data: {
        vaultId: ACTIVE_VAULT.id,
        vaultName: ACTIVE_VAULT.name,
        filePath: ACTIVE_VAULT.filePath,
        baseCurrency: "USD",
        timeoutSeconds: 900,
        accountCount: 6,
        settings: makeSettings(),
      },
    });
    vi.spyOn(commands, "registerExistingVault").mockImplementation(async () => {
      currentVaults = [{ ...ACTIVE_VAULT, isActive: false }, importedVaultSummary];
      return {
        status: "ok",
        data: {
          vaultId: importedVaultSummary.id,
          vaultName: importedVaultSummary.name,
          filePath: importedVaultSummary.filePath,
          baseCurrency: "EUR",
          timeoutSeconds: 300,
          accountCount: 6,
          settings: makeSettings({ baseCurrency: "EUR", timeoutSeconds: 300 }),
        },
      };
    });

    const personalSettings = makeSettings({
      baseCurrency: "USD",
      accountingPolicy: "FlexiblePersonal",
      timeoutSeconds: 900,
      privacyModeDefault: true,
      lockBeforeDate: null,
    });
    const importedSettings = makeSettings({
      baseCurrency: "EUR",
      accountingPolicy: "FlexiblePersonal",
      timeoutSeconds: 300,
      privacyModeDefault: false,
      lockBeforeDate: null,
    });

    vi.spyOn(commands, "getSettings").mockImplementation(async () => {
      const currentVaultId = useSessionStore.getState().session?.vaultId;
      return {
        status: "ok",
        data: currentVaultId === importedVaultSummary.id ? importedSettings : personalSettings,
      };
    });

    render(<App />);

    await user.type(await screen.findByLabelText(/Master Passphrase/i), "valid-master-passphrase");
    await user.click(screen.getByRole("button", { name: "Unlock Vault" }));

    await waitFor(() => {
      expect(screen.getByText("AES-256 UNLOCKED")).toBeInTheDocument();
      expect(screen.getByText("PRIVACY ON")).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "Settings" }));
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Settings" })).toBeInTheDocument();
      expect(screen.getByRole("radio", { name: /Flexible Personal/i })).toBeChecked();
    });

    await user.click(screen.getByRole("radio", { name: /Strict Audit/i }));
    await user.type(screen.getByLabelText(/Closed-Period Cutoff Date/i), "2025-12-31");
    expect(screen.getByText("Unsaved configuration changes pending")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reset" })).toBeInTheDocument();

    vi.spyOn(commands, "pickOpenFile").mockResolvedValue({
      status: "ok",
      data: "/tmp/archive.finnca",
    });

    await user.click(screen.getByRole("button", { name: "Manage vaults" }));
    await user.click(screen.getByRole("button", { name: "Open Existing .finnca" }));

    await user.click(screen.getByRole("button", { name: /Browse/i }));
    await waitFor(() => {
      expect(screen.getByLabelText(/Vault File Path/i)).toHaveValue("/tmp/archive.finnca");
    });
    const displayNameInput = screen.getByLabelText(/Display Name/i);
    await user.clear(displayNameInput);
    await user.type(displayNameInput, "Archive");
    await user.type(screen.getByLabelText(/Master Password/i), "archive-passphrase-1");
    await user.click(screen.getByRole("button", { name: "Open & Unlock Vault" }));

    await waitFor(() => {
      expect(screen.getByText("BASE: EUR")).toBeInTheDocument();
      expect(screen.getByText(/TIMEOUT: 0[45]:\d{2}/)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Primary Reporting Currency" })).toHaveTextContent(
        "EUR",
      );
      expect(screen.getByRole("radio", { name: /Flexible Personal/i })).toBeChecked();
    });

    expect(screen.getByLabelText(/Closed-Period Cutoff Date/i)).toHaveValue("");
    expect(screen.getByText("All vault settings synced")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Reset" })).not.toBeInTheDocument();
    expect(useUiStore.getState().privacyMode).toBe(false);
    expect(screen.queryByText("PRIVACY ON")).not.toBeInTheDocument();
  });

  it("unlock_split_layout_renders_specs_lock_reason_and_missing_file_recovery", async () => {
    const user = userEvent.setup();
    const missingVault: VaultSummary_Serialize = {
      ...ACTIVE_VAULT,
      id: "vault-missing",
      name: "Archived Ledger",
      filePath: "/home/user/.local/share/finnca/vaults/archived.finnca",
      fileExists: false,
    };

    vi.spyOn(commands, "listCurrencies").mockResolvedValue({
      status: "ok",
      data: TEST_CURRENCIES,
    });

    useSessionStore.setState({
      status: "locked",
      vaults: [missingVault],
      activeVaultId: missingVault.id,
      session: null,
      warningSeconds: null,
      lockReason: "Timeout",
    });

    render(
      <QueryClientProvider client={queryClient}>
        <VaultGate />
      </QueryClientProvider>,
    );

    expect(await screen.findByText("LOCKED WORKSPACE")).toBeInTheDocument();
    expect(
      screen.getAllByText("Locked automatically after inactivity").length,
    ).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("SQLCipher AES-256").length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("FILE MISSING").length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("…/vaults/archived.finnca").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByLabelText(/Master Passphrase/i)).toBeDisabled();
    expect(screen.getByRole("button", { name: "Unlock Vault" })).toBeDisabled();

    await user.click(screen.getByRole("button", { name: "Open Vault Manager" }));
    expect(useUiStore.getState().vaultManagerOpen).toBe(true);

    act(() => {
      useUiStore.getState().setVaultManagerOpen(false);
    });

    await user.click(screen.getByRole("button", { name: "New Vault" }));
    expect(screen.getByText("VAULT INITIALIZATION")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open existing .finnca file" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Back to Unlock" })).toBeInTheDocument();
  });

  it("left_rail_registered_vault_selector_switches_unlock_target_without_writing_config", async () => {
    const user = userEvent.setup();
    stubTauriEventListeners();

    const switchSpy = vi.spyOn(commands, "switchVault");
    const unlockSpy = vi.spyOn(commands, "unlockVault").mockResolvedValue({
      status: "ok",
      data: {
        vaultId: SECONDARY_VAULT.id,
        vaultName: SECONDARY_VAULT.name,
        filePath: SECONDARY_VAULT.filePath,
        baseCurrency: "EUR",
        timeoutSeconds: 900,
        accountCount: 10,
        settings: makeSettings({ baseCurrency: "EUR" }),
      },
    });

    useSessionStore.setState({
      status: "locked",
      vaults: [ACTIVE_VAULT, SECONDARY_VAULT],
      activeVaultId: ACTIVE_VAULT.id,
      session: null,
      warningSeconds: null,
      lockReason: null,
    });

    render(
      <QueryClientProvider client={queryClient}>
        <VaultGate />
      </QueryClientProvider>,
    );

    const vaultGroup = await screen.findByRole("group", { name: "Registered vaults" });
    const vaultButtons = vaultGroup.querySelectorAll("button[aria-pressed]");
    await user.click(vaultButtons[1] as HTMLElement);
    expect(switchSpy).not.toHaveBeenCalled();

    await user.type(screen.getByLabelText(/Master Passphrase/i), "studio-pass");
    await user.click(screen.getByRole("button", { name: "Unlock Vault" }));

    await waitFor(() => {
      expect(unlockSpy).toHaveBeenCalledWith(SECONDARY_VAULT.id, "studio-pass");
    });
  });

  it("unlocking_privacy_first_vault_applies_privacy_mode_synchronously_without_flash", () => {
    useUiStore.getState().setPrivacyMode(false);
    act(() => {
      useSessionStore.getState().setUnlocked({
        vaultId: SECONDARY_VAULT.id,
        vaultName: SECONDARY_VAULT.name,
        filePath: SECONDARY_VAULT.filePath,
        baseCurrency: "EUR",
        timeoutSeconds: 900,
        accountCount: 6,
        settings: makeSettings({ baseCurrency: "EUR", privacyModeDefault: true }),
      });
    });

    expect(useUiStore.getState().privacyMode).toBe(true);
  });
});
