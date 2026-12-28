import { CheckCircle2, Database, FolderCog, KeyRound, ShieldCheck } from "lucide-react";
import { type FormEvent, useMemo, useState } from "react";
import {
  Badge,
  Button,
  FieldError,
  FieldLabel,
  Panel,
  PanelBody,
  PanelHeader,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Status,
  ToggleSwitch,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui";
import { PasswordInput, PasswordStrengthMeter } from "@/features/auth/PasswordInput";
import { MIN_VAULT_PASSWORD_LENGTH } from "@/features/auth/passwordStrength";
import { commands, type IntegrityReport, type VaultSettings_Serialize } from "@/lib/bindings";
import { formatFinncaError } from "@/lib/format";
import { useSessionStore } from "@/stores/sessionStore";
import { useUiStore } from "@/stores/uiStore";
import { SettingRow, SettingsSaveBar } from "./SettingsPrimitives";
import { VaultDangerZonePanel } from "./VaultDangerZonePanel";

const TIMEOUT_PRESETS: ReadonlyArray<{ value: number; label: string }> = [
  { value: 0, label: "Never (Manual Lock Only)" },
  { value: 60, label: "1 minute" },
  { value: 300, label: "5 minutes" },
  { value: 900, label: "15 minutes" },
  { value: 1800, label: "30 minutes" },
  { value: 3600, label: "1 hour" },
];

export interface SecuritySettingsTabProps {
  draft: VaultSettings_Serialize | null;
  isDirty: boolean;
  isSaving: boolean;
  settingsError: string | null;
  dirtySummary?: string;
  updateDraft: <K extends keyof VaultSettings_Serialize>(
    key: K,
    value: VaultSettings_Serialize[K],
  ) => void;
  onSubmitSettings: (event: FormEvent<HTMLFormElement>) => Promise<void>;
}

export function SecuritySettingsTab({
  draft,
  isDirty,
  isSaving,
  settingsError,
  dirtySummary,
  updateDraft,
  onSubmitSettings,
}: SecuritySettingsTabProps) {
  const session = useSessionStore((state) => state.session);
  const setVaultManagerOpen = useUiStore((state) => state.setVaultManagerOpen);
  const pushToast = useUiStore((state) => state.pushToast);

  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmNewPassword, setConfirmNewPassword] = useState("");
  const [rekeyError, setRekeyError] = useState<string | null>(null);
  const [rekeySuccess, setRekeySuccess] = useState<string | null>(null);
  const [isRekeying, setIsRekeying] = useState(false);

  const [auditReport, setAuditReport] = useState<IntegrityReport | null>(null);
  const [auditError, setAuditError] = useState<string | null>(null);
  const [isAuditing, setIsAuditing] = useState(false);

  const timeoutOptions = useMemo(() => {
    const base = [...TIMEOUT_PRESETS];
    if (draft && !base.some((item) => item.value === draft.timeoutSeconds)) {
      base.push({
        value: draft.timeoutSeconds,
        label: `${draft.timeoutSeconds} seconds`,
      });
    }
    return base;
  }, [draft]);

  const handleRekeySubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setRekeyError(null);
    setRekeySuccess(null);

    if (currentPassword.length === 0) {
      setRekeyError("Enter your current master password.");
      return;
    }
    if (Array.from(newPassword).length < MIN_VAULT_PASSWORD_LENGTH) {
      setRekeyError(
        `New master password must be at least ${MIN_VAULT_PASSWORD_LENGTH} characters.`,
      );
      return;
    }
    if (newPassword === currentPassword) {
      setRekeyError("New master password must be different from your current password.");
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setRekeyError("New password and confirmation password do not match.");
      return;
    }

    setIsRekeying(true);
    try {
      const result = await commands.rekeyVault(currentPassword, newPassword, confirmNewPassword);
      if (result.status === "error") {
        setRekeyError(
          result.error.code === "InvalidPassphrase"
            ? "Current master passphrase is incorrect."
            : formatFinncaError(result.error),
        );
        return;
      }

      setCurrentPassword("");
      setNewPassword("");
      setConfirmNewPassword("");
      setRekeySuccess("Master passphrase rotated and vault database re-encrypted.");
      pushToast({
        tone: "positive",
        title: "Vault re-encrypted",
        description: "New Argon2id salt and SQLCipher key verified successfully.",
      });
    } catch (error) {
      setRekeyError(error instanceof Error ? error.message : "Failed to rotate vault password.");
    } finally {
      setIsRekeying(false);
    }
  };

  const handleRunIntegrityAudit = async () => {
    setAuditError(null);
    setIsAuditing(true);
    try {
      const result = await commands.auditVaultIntegrity();
      if (result.status === "error") {
        setAuditError(formatFinncaError(result.error));
        return;
      }
      setAuditReport(result.data);
    } catch (error) {
      setAuditError(error instanceof Error ? error.message : "Failed to run integrity audit.");
    } finally {
      setIsAuditing(false);
    }
  };

  return (
    <div className="space-y-[var(--space-section-gap)]">
      {draft && (
        <form
          onSubmit={(event) => void onSubmitSettings(event)}
          className="space-y-[var(--space-section-gap)]"
        >
          <Panel>
            <PanelHeader
              title="Session Lock & Idle Watchdog"
              description="Automatic lock countdown and OS lifecycle lock triggers."
            />
            <PanelBody className="divide-y divide-hairline">
              <SettingRow
                htmlFor="settings-timeout"
                label="Session Timeout"
                description="Automatic lock countdown triggered after user inactivity."
              >
                <Select
                  value={String(draft.timeoutSeconds)}
                  onValueChange={(value) => updateDraft("timeoutSeconds", Number(value))}
                  disabled={isSaving}
                >
                  <SelectTrigger id="settings-timeout" aria-label="Session Timeout">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {timeoutOptions.map((item) => (
                      <SelectItem key={item.value} value={String(item.value)}>
                        {item.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </SettingRow>

              <SettingRow
                htmlFor="settings-lock-minimize"
                label="Lock on Window Minimize"
                description="Immediately lock the active vault whenever the application window is minimized."
              >
                <ToggleSwitch
                  id="settings-lock-minimize"
                  label="Lock on Window Minimize"
                  checked={draft.lockOnMinimize}
                  onChange={(checked) => updateDraft("lockOnMinimize", checked)}
                  disabled={isSaving}
                />
              </SettingRow>

              <SettingRow
                htmlFor="settings-lock-suspend"
                label="Lock on System Suspend"
                description="Engage the lock curtain automatically when the host operating system sleeps."
              >
                <ToggleSwitch
                  id="settings-lock-suspend"
                  label="Lock on System Suspend"
                  checked={draft.lockOnSuspend}
                  onChange={(checked) => updateDraft("lockOnSuspend", checked)}
                  disabled={isSaving}
                />
              </SettingRow>
            </PanelBody>
          </Panel>

          <SettingsSaveBar
            isDirty={isDirty}
            isSaving={isSaving}
            error={settingsError}
            dirtySummary={dirtySummary}
          />
        </form>
      )}

      <div className="grid grid-cols-1 gap-[var(--space-section-gap)] lg:grid-cols-2">
        <Panel>
          <PanelHeader
            title="Rotate Master Passphrase"
            description="Re-encrypts the active .finnca file with a new Argon2id salt and SQLCipher key."
            actions={
              <KeyRound
                aria-hidden="true"
                className="h-3.5 w-3.5 text-ink-muted"
                strokeWidth={1.5}
              />
            }
          />
          <PanelBody>
            <form
              onSubmit={(event) => void handleRekeySubmit(event)}
              noValidate
              className="space-y-[var(--space-field-gap)]"
            >
              <div className="space-y-1">
                <FieldLabel htmlFor="rekey-current-password" required>
                  Current Password
                </FieldLabel>
                <PasswordInput
                  id="rekey-current-password"
                  inputSize="sm"
                  autoComplete="current-password"
                  value={currentPassword}
                  onChange={(event) => setCurrentPassword(event.target.value)}
                  placeholder="Enter current passphrase"
                  disabled={isRekeying}
                />
              </div>

              <div className="space-y-1">
                <FieldLabel
                  htmlFor="rekey-new-password"
                  required
                  hint={`Min ${MIN_VAULT_PASSWORD_LENGTH} chars`}
                >
                  New Password
                </FieldLabel>
                <PasswordInput
                  id="rekey-new-password"
                  inputSize="sm"
                  autoComplete="new-password"
                  value={newPassword}
                  onChange={(event) => setNewPassword(event.target.value)}
                  placeholder="Create new passphrase"
                  disabled={isRekeying}
                />
              </div>

              <PasswordStrengthMeter password={newPassword} />

              <div className="space-y-1">
                <FieldLabel htmlFor="rekey-confirm-password" required>
                  Confirm New Password
                </FieldLabel>
                <PasswordInput
                  id="rekey-confirm-password"
                  inputSize="sm"
                  autoComplete="new-password"
                  value={confirmNewPassword}
                  onChange={(event) => setConfirmNewPassword(event.target.value)}
                  placeholder="Re-enter new passphrase"
                  invalid={Boolean(rekeyError)}
                  aria-describedby={rekeyError ? "rekey-error" : undefined}
                  disabled={isRekeying}
                />
              </div>

              <FieldError id="rekey-error">{rekeyError}</FieldError>

              {rekeySuccess && (
                <div className="flex items-center gap-2 rounded-xs border border-positive-border bg-positive-subtle px-2.5 py-2 text-label text-positive">
                  <CheckCircle2 aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                  <span>{rekeySuccess}</span>
                </div>
              )}

              <Button
                type="submit"
                variant="secondary"
                size="sm"
                loading={isRekeying}
                className="w-full"
              >
                Update Master Password
              </Button>
            </form>
          </PanelBody>
        </Panel>

        <Panel>
          <PanelHeader
            title="Vault Integrity & Registry"
            description="Run SQLCipher HMAC verification, SQLite B-tree, and trial balance checks on demand."
            actions={
              <ShieldCheck
                aria-hidden="true"
                className="h-3.5 w-3.5 text-accent"
                strokeWidth={1.5}
              />
            }
          />
          <PanelBody className="flex flex-col justify-between gap-[var(--space-section-gap)]">
            <div className="space-y-3">
              <div className="rounded-xs border border-hairline bg-canvas p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-label font-medium text-ink">
                    <Database aria-hidden="true" className="h-3.5 w-3.5 text-ink-muted" />
                    <span>{session?.vaultName ?? "Active Vault"}</span>
                  </span>
                  <Badge tone="accent" mono size="xs">
                    SQLCIPHER AES-256
                  </Badge>
                </div>
                <Tooltip>
                  <TooltipTrigger
                    type="button"
                    className="mt-1.5 block max-w-full cursor-help truncate rounded-xs text-left font-mono text-label text-ink-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                  >
                    {session?.filePath ?? "—"}
                  </TooltipTrigger>
                  <TooltipContent className="max-w-[440px] break-all">
                    {session?.filePath ?? "No vault path available"}
                  </TooltipContent>
                </Tooltip>
              </div>

              {auditReport ? (
                <div className="space-y-[var(--space-field-gap)] rounded-xs border border-hairline-strong bg-canvas p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Status
                      tone={auditReport.cipherOk ? "positive" : "negative"}
                      label={auditReport.cipherOk ? "CIPHER OK" : "CIPHER ERROR"}
                    />
                    <Status
                      tone={auditReport.sqliteOk ? "positive" : "negative"}
                      label={auditReport.sqliteOk ? "SQLITE OK" : "SQLITE ERROR"}
                    />
                    <Status
                      tone={auditReport.trialBalanceOk ? "positive" : "negative"}
                      label={
                        auditReport.trialBalanceOk ? "TRIAL BALANCE OK" : "TRIAL BALANCE DRIFT"
                      }
                    />
                    <span className="font-mono text-caption text-ink-muted">
                      SQLCipher {auditReport.cipherVersion}
                    </span>
                  </div>
                  {auditReport.driftCurrencies.length > 0 && (
                    <p className="font-mono text-label text-negative">
                      Drift currencies: {auditReport.driftCurrencies.join(", ")}
                    </p>
                  )}
                  <p className="font-mono text-label text-ink-secondary">
                    {auditReport.details.length > 0
                      ? auditReport.details.join(" · ")
                      : "Zero HMAC, B-tree, or trial-balance anomalies detected."}
                  </p>
                </div>
              ) : (
                <p className="text-label leading-relaxed text-ink-muted">
                  Verify encrypted page HMAC tags, SQLite structural B-tree consistency, and
                  double-entry trial balance invariants for the currently unlocked vault.
                </p>
              )}

              <FieldError id="vault-audit-error">{auditError}</FieldError>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                loading={isAuditing}
                leftIcon={<ShieldCheck className="h-3.5 w-3.5" />}
                aria-describedby={auditError ? "vault-audit-error" : undefined}
                onClick={() => void handleRunIntegrityAudit()}
              >
                Run Integrity Audit
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                leftIcon={<FolderCog className="h-3.5 w-3.5" />}
                onClick={() => setVaultManagerOpen(true)}
              >
                Manage Vaults
              </Button>
            </div>
          </PanelBody>
        </Panel>
      </div>

      <VaultDangerZonePanel />
    </div>
  );
}
