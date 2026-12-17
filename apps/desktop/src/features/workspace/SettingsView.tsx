import { useQuery } from "@tanstack/react-query";
import {
  CheckCircle2,
  Database,
  FolderCog,
  KeyRound,
  RotateCcw,
  Save,
  ShieldCheck,
} from "lucide-react";
import { type FormEvent, type ReactNode, useEffect, useMemo, useState } from "react";
import { PageBody, PageFrame, PageHeader, PageToolbar } from "@/components/shell";
import {
  Badge,
  Button,
  Combobox,
  FieldError,
  FieldLabel,
  Input,
  Panel,
  PanelBody,
  PanelHeader,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Status,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  ToggleSwitch,
} from "@/components/ui";
import { PasswordInput, PasswordStrengthMeter } from "@/features/auth/PasswordInput";
import { MIN_VAULT_PASSWORD_LENGTH } from "@/features/auth/passwordStrength";
import {
  type AccountingPolicy,
  type AnimationLevel,
  commands,
  type EntryMode,
  type IntegrityReport,
  type UiDensity,
  type VaultSettings_Serialize,
} from "@/lib/bindings";
import { cn } from "@/lib/cn";
import {
  currenciesCatalogQueryKey,
  fetchCurrenciesFromIpc,
  toCurrencyComboboxOptions,
} from "@/lib/currencies";
import { isValidIsoDate } from "@/lib/dates";
import { formatFinncaError } from "@/lib/format";
import { queryClient } from "@/lib/queryClient";
import { useSessionStore } from "@/stores/sessionStore";
import { useUiStore } from "@/stores/uiStore";
import { AutomationRulesPanel } from "./AutomationRulesPanel";
import { KeyboardShortcutsPanel } from "./KeyboardShortcutsPanel";
import { PortabilityPanel } from "./PortabilityPanel";
import { vaultSettingsQueryKey } from "./queryKeys";
import { VaultDangerZonePanel } from "./VaultDangerZonePanel";

type SettingsTab = "general" | "security" | "rules" | "portability" | "interface";

const MONTH_OPTIONS = [
  { value: "1", label: "January" },
  { value: "2", label: "February" },
  { value: "3", label: "March" },
  { value: "4", label: "April" },
  { value: "5", label: "May" },
  { value: "6", label: "June" },
  { value: "7", label: "July" },
  { value: "8", label: "August" },
  { value: "9", label: "September" },
  { value: "10", label: "October" },
  { value: "11", label: "November" },
  { value: "12", label: "December" },
] as const;

const DATE_FORMAT_OPTIONS = ["YYYY-MM-DD", "DD/MM/YYYY", "MM/DD/YYYY", "DD MMM YYYY"] as const;

const TIMEOUT_PRESETS: ReadonlyArray<{ value: number; label: string }> = [
  { value: 0, label: "Never (Manual Lock Only)" },
  { value: 60, label: "1 minute" },
  { value: 300, label: "5 minutes" },
  { value: 900, label: "15 minutes" },
  { value: 1800, label: "30 minutes" },
  { value: 3600, label: "1 hour" },
];

export function applyMotionPreference(level: AnimationLevel): void {
  if (typeof document === "undefined") {
    return;
  }
  if (level === "Reduced") {
    document.documentElement.dataset.motion = "reduced";
  } else {
    document.documentElement.removeAttribute("data-motion");
  }
}

interface SettingRowProps {
  label: string;
  description: string;
  htmlFor?: string;
  children: ReactNode;
}

function SettingRow({ label, description, htmlFor, children }: SettingRowProps) {
  return (
    <div className="grid grid-cols-1 items-start gap-3 py-3.5 first:pt-0 last:pb-0 md:grid-cols-[minmax(0,1fr)_280px]">
      <div className="min-w-0">
        {htmlFor ? (
          <label htmlFor={htmlFor} className="block text-xs font-medium text-ink">
            {label}
          </label>
        ) : (
          <div className="text-xs font-medium text-ink">{label}</div>
        )}
        <p className="mt-0.5 text-[11px] leading-relaxed text-ink-muted">{description}</p>
      </div>
      <div className="flex flex-col items-stretch justify-center">{children}</div>
    </div>
  );
}

interface SegmentedRadioOption<T extends string> {
  value: T;
  label: string;
  hint?: string;
}

interface SegmentedRadioGroupProps<T extends string> {
  ariaLabel: string;
  value: T;
  options: readonly SegmentedRadioOption<T>[];
  onChange: (value: T) => void;
  disabled?: boolean;
}

function SegmentedRadioGroup<T extends string>({
  ariaLabel,
  value,
  options,
  onChange,
  disabled = false,
}: SegmentedRadioGroupProps<T>) {
  return (
    <div role="radiogroup" aria-label={ariaLabel} className="grid grid-cols-2 gap-1.5">
      {options.map((option) => {
        const checked = option.value === value;
        return (
          <label
            key={option.value}
            className={cn(
              "flex flex-col items-start rounded-xs border px-2.5 py-2 text-left transition-colors duration-100 cursor-pointer",
              checked
                ? "border-accent bg-accent-subtle text-ink"
                : "border-hairline-strong bg-canvas text-ink-secondary hover:border-ink-subtle hover:bg-hover hover:text-ink",
              disabled && "pointer-events-none opacity-50",
            )}
          >
            <input
              type="radio"
              name={ariaLabel}
              value={option.value}
              checked={checked}
              disabled={disabled}
              onChange={() => onChange(option.value)}
              className="sr-only"
            />
            <span className="text-xs font-medium">{option.label}</span>
            {option.hint && (
              <span className="mt-0.5 text-[10px] leading-snug text-ink-muted">{option.hint}</span>
            )}
          </label>
        );
      })}
    </div>
  );
}

interface SettingsSaveBarProps {
  isDirty: boolean;
  isSaving: boolean;
  error: string | null;
}

function SettingsSaveBar({ isDirty, isSaving, error }: SettingsSaveBarProps) {
  return (
    <div className="space-y-3">
      {error && (
        <div
          role="alert"
          className="rounded-xs border border-negative-border bg-negative-subtle px-3 py-2 text-xs text-negative"
        >
          {error}
        </div>
      )}

      <div className="flex items-center justify-between gap-3 rounded-xs border border-hairline bg-surface px-4 py-3">
        <span className="font-mono text-[11px] text-ink-muted">
          {isDirty ? "Unsaved configuration changes pending" : "All vault settings synced"}
        </span>
        <Button
          type="submit"
          variant="primary"
          size="sm"
          loading={isSaving}
          leftIcon={<Save className="h-3.5 w-3.5" />}
        >
          Save Settings
        </Button>
      </div>
    </div>
  );
}

/**
 * Modular tabbed Settings workbench organizing General & Accounting, Security & Vault,
 * Automation Rules, Data & Portability, and Interface & Shortcuts.
 */
export function SettingsView() {
  const session = useSessionStore((state) => state.session);
  const setUnlocked = useSessionStore((state) => state.setUnlocked);
  const setVaultManagerOpen = useUiStore((state) => state.setVaultManagerOpen);
  const pushToast = useUiStore((state) => state.pushToast);

  const [activeTab, setActiveTab] = useState<SettingsTab>("general");

  const settingsKey = useMemo(() => vaultSettingsQueryKey(session?.vaultId), [session?.vaultId]);

  const settingsQuery = useQuery({
    queryKey: settingsKey,
    enabled: Boolean(session),
    queryFn: async () => {
      const result = await commands.getSettings();
      if (result.status === "error") {
        throw new Error(formatFinncaError(result.error));
      }
      return result.data;
    },
  });

  const currenciesQuery = useQuery({
    queryKey: currenciesCatalogQueryKey(session?.vaultId),
    queryFn: fetchCurrenciesFromIpc,
  });

  const currencyOptions = useMemo(
    () => toCurrencyComboboxOptions(currenciesQuery.data ?? []),
    [currenciesQuery.data],
  );

  const [draft, setDraft] = useState<VaultSettings_Serialize | null>(null);
  const [lockDateInput, setLockDateInput] = useState("");
  const [isDirty, setIsDirty] = useState(false);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmNewPassword, setConfirmNewPassword] = useState("");
  const [rekeyError, setRekeyError] = useState<string | null>(null);
  const [rekeySuccess, setRekeySuccess] = useState<string | null>(null);
  const [isRekeying, setIsRekeying] = useState(false);

  const [auditReport, setAuditReport] = useState<IntegrityReport | null>(null);
  const [auditError, setAuditError] = useState<string | null>(null);
  const [isAuditing, setIsAuditing] = useState(false);

  useEffect(() => {
    if (settingsQuery.data && !isDirty) {
      setDraft(settingsQuery.data);
      setLockDateInput(settingsQuery.data.lockBeforeDate ?? "");
      applyMotionPreference(settingsQuery.data.animationLevel);
    }
  }, [isDirty, settingsQuery.data]);

  const updateDraft = <K extends keyof VaultSettings_Serialize>(
    key: K,
    value: VaultSettings_Serialize[K],
  ) => {
    setDraft((prev) => (prev ? { ...prev, [key]: value } : prev));
    setIsDirty(true);
    setSettingsError(null);
  };

  const handleResetDraft = () => {
    if (!settingsQuery.data) {
      return;
    }
    setDraft(settingsQuery.data);
    setLockDateInput(settingsQuery.data.lockBeforeDate ?? "");
    setIsDirty(false);
    setSettingsError(null);
  };

  const handleSaveSettings = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!draft || !session) {
      return;
    }

    const trimmedCutoff = lockDateInput.trim();
    if (trimmedCutoff.length > 0 && !isValidIsoDate(trimmedCutoff)) {
      setSettingsError("Closed-period cutoff date must be a valid YYYY-MM-DD date.");
      return;
    }

    setSettingsError(null);
    setIsSaving(true);
    try {
      const payload: VaultSettings_Serialize = {
        ...draft,
        lockBeforeDate: trimmedCutoff.length > 0 ? trimmedCutoff : null,
      };
      const result = await commands.updateSettings(payload);
      if (result.status === "error") {
        setSettingsError(formatFinncaError(result.error));
        return;
      }

      queryClient.setQueryData(settingsKey, result.data);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["reports"] }),
        queryClient.invalidateQueries({ queryKey: ["fx"] }),
        queryClient.invalidateQueries({ queryKey: ["currencies"] }),
        queryClient.invalidateQueries({ queryKey: ["accounts"] }),
        queryClient.invalidateQueries({ queryKey: ["planning"] }),
      ]);
      setDraft(result.data);
      setLockDateInput(result.data.lockBeforeDate ?? "");
      setIsDirty(false);
      applyMotionPreference(result.data.animationLevel);
      setUnlocked({
        ...session,
        baseCurrency: result.data.baseCurrency,
        timeoutSeconds: result.data.timeoutSeconds,
      });

      pushToast({
        tone: "positive",
        title: "Settings saved",
        description: "Vault security and accounting configuration persisted.",
      });
    } catch (error) {
      setSettingsError(error instanceof Error ? error.message : "Failed to save vault settings.");
    } finally {
      setIsSaving(false);
    }
  };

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

  const dateFormatOptions = useMemo(() => {
    const items: string[] = [...DATE_FORMAT_OPTIONS];
    if (draft && !items.includes(draft.dateFormat)) {
      items.push(draft.dateFormat);
    }
    return items;
  }, [draft]);

  return (
    <PageFrame>
      <PageHeader>
        <div>
          <h1 className="text-[15px] font-semibold leading-tight tracking-tight text-ink">
            Settings
          </h1>
          <p className="mt-0.5 text-[11px] text-ink-muted">
            Accounting policy, encrypted vault security, automation rules, data portability, and
            keyboard shortcuts.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="secondary"
            size="xs"
            leftIcon={<FolderCog className="h-3.5 w-3.5" />}
            onClick={() => setVaultManagerOpen(true)}
          >
            Manage Vaults
          </Button>
          {isDirty && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              leftIcon={<RotateCcw className="h-3.5 w-3.5" />}
              onClick={handleResetDraft}
              disabled={isSaving}
            >
              Reset
            </Button>
          )}
        </div>
      </PageHeader>

      <Tabs
        value={activeTab}
        onValueChange={(value) => setActiveTab(value as SettingsTab)}
        className="flex min-h-0 flex-1 flex-col overflow-hidden"
      >
        <PageToolbar className="py-2" innerClassName="overflow-x-auto">
          <TabsList variant="segmented" aria-label="Settings categories" className="h-7 p-0.5">
            <TabsTrigger value="general" className="h-6 px-2.5 text-[11px]">
              General & Accounting
            </TabsTrigger>
            <TabsTrigger value="security" className="h-6 px-2.5 text-[11px]">
              Security & Vault
            </TabsTrigger>
            <TabsTrigger value="rules" className="h-6 px-2.5 text-[11px]">
              Automation Rules
            </TabsTrigger>
            <TabsTrigger value="portability" className="h-6 px-2.5 text-[11px]">
              Data & Portability
            </TabsTrigger>
            <TabsTrigger value="interface" className="h-6 px-2.5 text-[11px]">
              Interface & Shortcuts
            </TabsTrigger>
          </TabsList>
        </PageToolbar>

        <PageBody scroll="panel" maxWidthClassName="max-w-5xl" innerClassName="space-y-5">
          {settingsQuery.isError && (
            <div
              role="alert"
              className="flex items-center justify-between gap-3 rounded-xs border border-negative-border bg-negative-subtle px-4 py-3 text-xs text-negative"
            >
              <span>
                {settingsQuery.error instanceof Error
                  ? settingsQuery.error.message
                  : "Failed to load vault settings."}
              </span>
              <Button size="xs" variant="secondary" onClick={() => void settingsQuery.refetch()}>
                Retry
              </Button>
            </div>
          )}

          <TabsContent value="general" className="mt-0">
            {draft && (
              <form onSubmit={(event) => void handleSaveSettings(event)} className="space-y-5">
                <Panel>
                  <PanelHeader
                    title="Accounting & Multi-Currency Reporting"
                    description="Governs base reporting currency, fiscal calendar, and ledger immutability."
                    actions={
                      <Badge tone="accent" mono>
                        {draft.baseCurrency}
                      </Badge>
                    }
                  />
                  <PanelBody className="divide-y divide-hairline">
                    <SettingRow
                      htmlFor="settings-base-currency"
                      label="Primary Reporting Currency"
                      description="Default base currency used in statusline telemetry and multi-currency consolidation."
                    >
                      <Combobox
                        id="settings-base-currency"
                        ariaLabel="Primary Reporting Currency"
                        options={currencyOptions}
                        value={draft.baseCurrency}
                        onValueChange={(value) => updateDraft("baseCurrency", value)}
                        placeholder="Select reporting currency..."
                        searchPlaceholder="Filter currency code or name..."
                        disabled={isSaving || currenciesQuery.isLoading}
                      />
                    </SettingRow>

                    <SettingRow
                      htmlFor="settings-fiscal-month"
                      label="Fiscal Year Start Month"
                      description="Starting calendar month for annual financial summaries."
                    >
                      <Select
                        value={String(draft.fiscalYearStartMonth)}
                        onValueChange={(value) =>
                          updateDraft("fiscalYearStartMonth", Number(value))
                        }
                        disabled={isSaving}
                      >
                        <SelectTrigger
                          id="settings-fiscal-month"
                          aria-label="Fiscal Year Start Month"
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {MONTH_OPTIONS.map((month) => (
                            <SelectItem key={month.value} value={month.value}>
                              {month.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </SettingRow>

                    <SettingRow
                      htmlFor="settings-date-format"
                      label="Date Display Format"
                      description="Pattern applied when rendering transaction and statement dates."
                    >
                      <Select
                        value={draft.dateFormat}
                        onValueChange={(value) => updateDraft("dateFormat", value)}
                        disabled={isSaving}
                      >
                        <SelectTrigger id="settings-date-format" aria-label="Date Display Format">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {dateFormatOptions.map((pattern) => (
                            <SelectItem key={pattern} value={pattern}>
                              {pattern}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </SettingRow>

                    <SettingRow
                      label="Default Entry Mode"
                      description="Preferred composer layout when recording new double-entry transactions."
                    >
                      <SegmentedRadioGroup<EntryMode>
                        ariaLabel="Default Entry Mode"
                        value={draft.defaultEntryMode}
                        onChange={(value) => updateDraft("defaultEntryMode", value)}
                        disabled={isSaving}
                        options={[
                          { value: "Quick", label: "Quick Entry", hint: "Two-line transfer" },
                          { value: "Split", label: "Split Journal", hint: "Multi-posting grid" },
                        ]}
                      />
                    </SettingRow>

                    <SettingRow
                      label="Accounting Policy"
                      description="Flexible Personal allows direct edits; Strict Audit enforces reversal-only corrections."
                    >
                      <SegmentedRadioGroup<AccountingPolicy>
                        ariaLabel="Accounting Policy"
                        value={draft.accountingPolicy}
                        onChange={(value) => updateDraft("accountingPolicy", value)}
                        disabled={isSaving}
                        options={[
                          {
                            value: "FlexiblePersonal",
                            label: "Flexible Personal",
                            hint: "Direct entry edits",
                          },
                          {
                            value: "StrictAudit",
                            label: "Strict Audit",
                            hint: "Immutable & reversals",
                          },
                        ]}
                      />
                    </SettingRow>

                    <SettingRow
                      htmlFor="settings-lock-before-date"
                      label="Closed-Period Cutoff Date"
                      description="Optional YYYY-MM-DD date prior to which Strict Audit locks postings."
                    >
                      <div className="flex items-center gap-2">
                        <Input
                          id="settings-lock-before-date"
                          mono
                          value={lockDateInput}
                          onChange={(event) => {
                            setLockDateInput(event.target.value);
                            setIsDirty(true);
                            setSettingsError(null);
                          }}
                          placeholder="YYYY-MM-DD (optional)"
                          containerClassName="flex-1"
                          disabled={isSaving}
                        />
                        {lockDateInput.length > 0 && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => {
                              setLockDateInput("");
                              updateDraft("lockBeforeDate", null);
                            }}
                          >
                            Clear
                          </Button>
                        )}
                      </div>
                    </SettingRow>
                  </PanelBody>
                </Panel>

                <SettingsSaveBar isDirty={isDirty} isSaving={isSaving} error={settingsError} />
              </form>
            )}
          </TabsContent>

          <TabsContent value="security" className="mt-0 space-y-5">
            {draft && (
              <form onSubmit={(event) => void handleSaveSettings(event)} className="space-y-5">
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

                <SettingsSaveBar isDirty={isDirty} isSaving={isSaving} error={settingsError} />
              </form>
            )}

            <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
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
                    className="space-y-3"
                  >
                    <div className="space-y-1">
                      <FieldLabel htmlFor="rekey-current-password" required>
                        Current Password
                      </FieldLabel>
                      <PasswordInput
                        id="rekey-current-password"
                        inputSize="sm"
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
                        value={confirmNewPassword}
                        onChange={(event) => setConfirmNewPassword(event.target.value)}
                        placeholder="Re-enter new passphrase"
                        disabled={isRekeying}
                      />
                    </div>

                    <FieldError>{rekeyError}</FieldError>

                    {rekeySuccess && (
                      <div className="flex items-center gap-2 rounded-xs border border-positive-border bg-positive-subtle px-2.5 py-2 text-[11px] text-positive">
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
                <PanelBody className="flex flex-col justify-between gap-4">
                  <div className="space-y-3">
                    <div className="rounded-xs border border-hairline bg-canvas p-3">
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-ink">
                          <Database aria-hidden="true" className="h-3.5 w-3.5 text-ink-muted" />
                          <span>{session?.vaultName ?? "Active Vault"}</span>
                        </span>
                        <Badge tone="accent" mono size="xs">
                          SQLCIPHER AES-256
                        </Badge>
                      </div>
                      <p
                        title={session?.filePath}
                        className="mt-1.5 truncate font-mono text-[11px] text-ink-muted"
                      >
                        {session?.filePath ?? "—"}
                      </p>
                    </div>

                    {auditReport ? (
                      <div className="space-y-2 rounded-xs border border-hairline-strong bg-canvas p-3">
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
                              auditReport.trialBalanceOk
                                ? "TRIAL BALANCE OK"
                                : "TRIAL BALANCE DRIFT"
                            }
                          />
                          <span className="font-mono text-[10px] text-ink-muted">
                            SQLCipher {auditReport.cipherVersion}
                          </span>
                        </div>
                        {auditReport.driftCurrencies.length > 0 && (
                          <p className="font-mono text-[11px] text-negative">
                            Drift currencies: {auditReport.driftCurrencies.join(", ")}
                          </p>
                        )}
                        <p className="font-mono text-[11px] text-ink-secondary">
                          {auditReport.details.length > 0
                            ? auditReport.details.join(" · ")
                            : "Zero HMAC, B-tree, or trial-balance anomalies detected."}
                        </p>
                      </div>
                    ) : (
                      <p className="text-xs leading-relaxed text-ink-muted">
                        Verify encrypted page HMAC tags, SQLite structural B-tree consistency, and
                        double-entry trial balance invariants for the currently unlocked vault.
                      </p>
                    )}

                    <FieldError>{auditError}</FieldError>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      loading={isAuditing}
                      leftIcon={<ShieldCheck className="h-3.5 w-3.5" />}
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
          </TabsContent>

          <TabsContent value="rules" className="mt-0">
            <AutomationRulesPanel />
          </TabsContent>

          <TabsContent value="portability" className="mt-0">
            <PortabilityPanel />
          </TabsContent>

          <TabsContent value="interface" className="mt-0 space-y-5">
            {draft && (
              <form onSubmit={(event) => void handleSaveSettings(event)} className="space-y-5">
                <Panel>
                  <PanelHeader
                    title="Interface Density, Privacy & Motion"
                    description="Customize utilitarian spacing rhythm, default privacy masking, and motion level."
                  />
                  <PanelBody className="divide-y divide-hairline">
                    <SettingRow
                      htmlFor="settings-privacy-default"
                      label="Privacy Mode on Unlock"
                      description="Start every newly unlocked session with monetary figures masked."
                    >
                      <ToggleSwitch
                        id="settings-privacy-default"
                        label="Privacy Mode on Unlock"
                        checked={draft.privacyModeDefault}
                        onChange={(checked) => updateDraft("privacyModeDefault", checked)}
                        disabled={isSaving}
                      />
                    </SettingRow>

                    <SettingRow
                      label="Layout Density"
                      description="Controls spacing rhythm across ledger tables, panels, and account rows."
                    >
                      <SegmentedRadioGroup<UiDensity>
                        ariaLabel="Layout Density"
                        value={draft.density}
                        onChange={(value) => updateDraft("density", value)}
                        disabled={isSaving}
                        options={[
                          { value: "Compact", label: "Compact", hint: "High data density" },
                          { value: "Comfortable", label: "Comfortable", hint: "Relaxed padding" },
                        ]}
                      />
                    </SettingRow>

                    <SettingRow
                      label="Animation Level"
                      description="Select reduced motion to disable non-essential interface transitions."
                    >
                      <SegmentedRadioGroup<AnimationLevel>
                        ariaLabel="Animation Level"
                        value={draft.animationLevel}
                        onChange={(value) => updateDraft("animationLevel", value)}
                        disabled={isSaving}
                        options={[
                          { value: "Full", label: "Full", hint: "Snappy feedback" },
                          { value: "Reduced", label: "Reduced", hint: "Minimal motion" },
                        ]}
                      />
                    </SettingRow>
                  </PanelBody>
                </Panel>

                <SettingsSaveBar isDirty={isDirty} isSaving={isSaving} error={settingsError} />
              </form>
            )}

            <KeyboardShortcutsPanel />
          </TabsContent>
        </PageBody>
      </Tabs>
    </PageFrame>
  );
}
