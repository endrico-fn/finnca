import { useQuery } from "@tanstack/react-query";
import { FolderCog, RotateCcw } from "lucide-react";
import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { PageBody, PageFrame, PageHeader, PageToolbar } from "@/components/shell";
import {
  AlertBanner,
  Button,
  LoadingState,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@/components/ui";
import { useVaultSettings } from "@/hooks/useVaultQueries";
import { commands, type VaultSettings_Serialize } from "@/lib/bindings";
import {
  currenciesCatalogQueryKey,
  fetchCurrenciesFromIpc,
  toCurrencyComboboxOptions,
} from "@/lib/currencies";
import { isValidIsoDate } from "@/lib/dates";
import { formatFinncaError } from "@/lib/format";
import { applyDensityPreference, applyMotionPreference } from "@/lib/preferences";
import { clearSessionOnLock, queryClient } from "@/lib/queryClient";
import {
  ACCOUNTS_QUERY_KEY,
  CURRENCIES_QUERY_KEY,
  FX_QUERY_KEY,
  PLANNING_QUERY_KEY,
  REPORTS_QUERY_KEY,
  vaultSettingsQueryKey,
} from "@/lib/queryKeys";
import { useSessionStore } from "@/stores/sessionStore";
import { useUiStore } from "@/stores/uiStore";
import { AuditLogPanel } from "./AuditLogPanel";
import { AutomationRulesPanel } from "./AutomationRulesPanel";
import { GeneralSettingsTab } from "./GeneralSettingsTab";
import { InterfaceSettingsTab } from "./InterfaceSettingsTab";
import { PortabilityPanel } from "./PortabilityPanel";
import { SecuritySettingsTab } from "./SecuritySettingsTab";
import { TagManagerPanel } from "./TagManagerPanel";

type SettingsTab = "general" | "security" | "rules" | "tags" | "portability" | "interface";
type PersistedSettingsTab = "general" | "security" | "interface";

const GENERAL_SETTING_KEYS = [
  "baseCurrency",
  "fiscalYearStartMonth",
  "dateFormat",
  "defaultEntryMode",
  "accountingPolicy",
  "lockBeforeDate",
] as const;

const SECURITY_SETTING_KEYS = ["timeoutSeconds", "lockOnMinimize", "lockOnSuspend"] as const;

const INTERFACE_SETTING_KEYS = ["privacyModeDefault", "density", "animationLevel"] as const;

const TAB_SETTING_KEYS: Record<
  PersistedSettingsTab,
  ReadonlyArray<keyof VaultSettings_Serialize>
> = {
  general: GENERAL_SETTING_KEYS,
  security: SECURITY_SETTING_KEYS,
  interface: INTERFACE_SETTING_KEYS,
};

const TAB_DISPLAY_LABELS: Record<PersistedSettingsTab, string> = {
  general: "General & Accounting",
  security: "Security & Vault",
  interface: "Interface & Shortcuts",
};

function isTabDraftDirty(
  persisted: VaultSettings_Serialize | undefined,
  draft: VaultSettings_Serialize | null,
  tab: PersistedSettingsTab,
  lockDateInput: string,
): boolean {
  if (!persisted || !draft) {
    return false;
  }
  for (const key of TAB_SETTING_KEYS[tab]) {
    if (key === "lockBeforeDate") {
      if ((persisted.lockBeforeDate ?? "") !== lockDateInput.trim()) {
        return true;
      }
      continue;
    }
    if (persisted[key] !== draft[key]) {
      return true;
    }
  }
  return false;
}

export function SettingsView() {
  const session = useSessionStore((state) => state.session);
  const setUnlocked = useSessionStore((state) => state.setUnlocked);
  const setVaultManagerOpen = useUiStore((state) => state.setVaultManagerOpen);
  const setDateFormat = useUiStore((state) => state.setDateFormat);
  const setAnimationLevel = useUiStore((state) => state.setAnimationLevel);
  const setDensity = useUiStore((state) => state.setDensity);
  const pushToast = useUiStore((state) => state.pushToast);

  const [activeTab, setActiveTab] = useState<SettingsTab>("general");

  const settingsQuery = useVaultSettings();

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
  const syncedVaultIdRef = useRef<string | null>(session?.vaultId ?? null);
  const [tabErrors, setTabErrors] = useState<Record<PersistedSettingsTab, string | null>>({
    general: null,
    security: null,
    interface: null,
  });
  const [isSaving, setIsSaving] = useState(false);

  const isGeneralDirty = isTabDraftDirty(settingsQuery.data, draft, "general", lockDateInput);
  const isSecurityDirty = isTabDraftDirty(settingsQuery.data, draft, "security", lockDateInput);
  const isInterfaceDirty = isTabDraftDirty(settingsQuery.data, draft, "interface", lockDateInput);
  const dirtyTabs: PersistedSettingsTab[] = [];
  if (isGeneralDirty) dirtyTabs.push("general");
  if (isSecurityDirty) dirtyTabs.push("security");
  if (isInterfaceDirty) dirtyTabs.push("interface");
  const hasAnyDirty = dirtyTabs.length > 0;
  const activePersistedTab: PersistedSettingsTab | null =
    activeTab === "general" || activeTab === "security" || activeTab === "interface"
      ? activeTab
      : null;
  const isActiveTabDirty =
    activePersistedTab === "general"
      ? isGeneralDirty
      : activePersistedTab === "security"
        ? isSecurityDirty
        : activePersistedTab === "interface"
          ? isInterfaceDirty
          : false;
  const singleDirtyTab = dirtyTabs.length === 1 ? dirtyTabs[0] : undefined;
  const dirtySummary =
    dirtyTabs.length > 1
      ? `Unsaved changes in ${dirtyTabs.map((t) => TAB_DISPLAY_LABELS[t]).join(", ")}`
      : singleDirtyTab && singleDirtyTab !== activePersistedTab
        ? `Unsaved changes in ${TAB_DISPLAY_LABELS[singleDirtyTab]}`
        : undefined;

  useEffect(() => {
    const currentVaultId = session?.vaultId ?? null;
    const vaultChanged = syncedVaultIdRef.current !== currentVaultId;
    const persisted = settingsQuery.data;
    if (vaultChanged) {
      syncedVaultIdRef.current = currentVaultId;
      setDraft(persisted ?? null);
      setLockDateInput(persisted?.lockBeforeDate ?? "");
      setTabErrors({ general: null, security: null, interface: null });
    }
    if (!persisted) {
      return;
    }
    if (!vaultChanged && (!draft || (!hasAnyDirty && draft !== persisted))) {
      setDraft(persisted);
      setLockDateInput(persisted.lockBeforeDate ?? "");
    }
    if (vaultChanged || !hasAnyDirty) {
      applyMotionPreference(persisted.animationLevel);
      applyDensityPreference(persisted.density);
      setAnimationLevel(persisted.animationLevel);
      setDateFormat(persisted.dateFormat);
      setDensity(persisted.density);
    }
  }, [
    draft,
    hasAnyDirty,
    session?.vaultId,
    setAnimationLevel,
    setDateFormat,
    setDensity,
    settingsQuery.data,
  ]);

  const updateTabDraft = <K extends keyof VaultSettings_Serialize>(
    tab: PersistedSettingsTab,
    key: K,
    value: VaultSettings_Serialize[K],
  ) => {
    setDraft((prev) => (prev ? { ...prev, [key]: value } : prev));
    setTabErrors((prev) => (prev[tab] ? { ...prev, [tab]: null } : prev));
  };

  const handleResetActiveTab = () => {
    const persisted = settingsQuery.data;
    if (!persisted || !activePersistedTab) {
      return;
    }
    setDraft((prev) => {
      if (!prev) {
        return persisted;
      }
      const next: VaultSettings_Serialize = { ...prev };
      const record = next as Record<keyof VaultSettings_Serialize, unknown>;
      for (const key of TAB_SETTING_KEYS[activePersistedTab]) {
        record[key] = persisted[key];
      }
      return next;
    });
    if (activePersistedTab === "general") {
      setLockDateInput(persisted.lockBeforeDate ?? "");
    }
    setTabErrors((prev) => ({ ...prev, [activePersistedTab]: null }));
  };

  const handleSaveTabSettings = async (
    tab: PersistedSettingsTab,
    event: FormEvent<HTMLFormElement>,
  ) => {
    event.preventDefault();
    const persisted = settingsQuery.data;
    if (!draft || !persisted || !session) {
      return;
    }

    const trimmedCutoff = lockDateInput.trim();
    if (tab === "general" && trimmedCutoff.length > 0 && !isValidIsoDate(trimmedCutoff)) {
      setTabErrors((prev) => ({
        ...prev,
        general: "Closed-period cutoff date must be a valid YYYY-MM-DD date.",
      }));
      return;
    }

    setTabErrors((prev) => ({ ...prev, [tab]: null }));
    setIsSaving(true);
    try {
      const payload: VaultSettings_Serialize = { ...persisted };
      const payloadRecord = payload as Record<keyof VaultSettings_Serialize, unknown>;
      for (const key of TAB_SETTING_KEYS[tab]) {
        payloadRecord[key] =
          key === "lockBeforeDate" ? (trimmedCutoff.length > 0 ? trimmedCutoff : null) : draft[key];
      }
      const result = await commands.updateSettings(payload);
      if (result.status === "error") {
        if (result.error.code === "VaultLocked") {
          clearSessionOnLock("Timeout");
          return;
        }
        setTabErrors((prev) => ({ ...prev, [tab]: formatFinncaError(result.error) }));
        return;
      }

      const saved = result.data;
      queryClient.setQueryData(vaultSettingsQueryKey(session.vaultId), saved);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: REPORTS_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: FX_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: CURRENCIES_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: ACCOUNTS_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: PLANNING_QUERY_KEY }),
      ]);
      setDraft((prev) => {
        if (!prev) {
          return saved;
        }
        const next: VaultSettings_Serialize = { ...prev };
        const nextRecord = next as Record<keyof VaultSettings_Serialize, unknown>;
        for (const key of TAB_SETTING_KEYS[tab]) {
          nextRecord[key] = saved[key];
        }
        return next;
      });
      if (tab === "general") {
        setLockDateInput(saved.lockBeforeDate ?? "");
        setDateFormat(saved.dateFormat);
      } else if (tab === "interface") {
        applyMotionPreference(saved.animationLevel);
        applyDensityPreference(saved.density);
        setAnimationLevel(saved.animationLevel);
        setDensity(saved.density);
      }
      setUnlocked({
        ...session,
        baseCurrency: saved.baseCurrency,
        timeoutSeconds: saved.timeoutSeconds,
      });

      pushToast({
        tone: "positive",
        title: "Settings saved",
        description: `${TAB_DISPLAY_LABELS[tab]} settings persisted.`,
      });
    } catch (error) {
      setTabErrors((prev) => ({
        ...prev,
        [tab]: error instanceof Error ? error.message : "Failed to save vault settings.",
      }));
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <PageFrame>
      <PageHeader>
        <div>
          <h1 className="text-title font-semibold leading-tight tracking-tight text-ink">
            Settings
          </h1>
          <p className="mt-0.5 text-label text-ink-muted">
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
          {isActiveTabDirty && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              leftIcon={<RotateCcw className="h-3.5 w-3.5" />}
              onClick={handleResetActiveTab}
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
        <PageToolbar innerClassName="overflow-x-auto">
          <TabsList variant="segmented" aria-label="Settings categories" className="h-7 p-0.5">
            <TabsTrigger value="general" className="h-6 px-2.5 text-label">
              <span>General & Accounting</span>
              {isGeneralDirty && (
                <>
                  <span
                    aria-hidden="true"
                    className="ml-1.5 inline-block h-1.5 w-1.5 rounded-full bg-accent"
                  />
                  <span className="sr-only"> (unsaved changes)</span>
                </>
              )}
            </TabsTrigger>
            <TabsTrigger value="security" className="h-6 px-2.5 text-label">
              <span>Security & Vault</span>
              {isSecurityDirty && (
                <>
                  <span
                    aria-hidden="true"
                    className="ml-1.5 inline-block h-1.5 w-1.5 rounded-full bg-accent"
                  />
                  <span className="sr-only"> (unsaved changes)</span>
                </>
              )}
            </TabsTrigger>
            <TabsTrigger value="rules" className="h-6 px-2.5 text-label">
              Automation Rules
            </TabsTrigger>
            <TabsTrigger value="tags" className="h-6 px-2.5 text-label">
              Tags & Audit
            </TabsTrigger>
            <TabsTrigger value="portability" className="h-6 px-2.5 text-label">
              Data & Portability
            </TabsTrigger>
            <TabsTrigger value="interface" className="h-6 px-2.5 text-label">
              <span>Interface & Shortcuts</span>
              {isInterfaceDirty && (
                <>
                  <span
                    aria-hidden="true"
                    className="ml-1.5 inline-block h-1.5 w-1.5 rounded-full bg-accent"
                  />
                  <span className="sr-only"> (unsaved changes)</span>
                </>
              )}
            </TabsTrigger>
          </TabsList>
        </PageToolbar>

        <PageBody
          scroll="panel"
          maxWidthClassName="max-w-5xl"
          innerClassName="space-y-[var(--space-section-gap)]"
        >
          {settingsQuery.isError && (
            <AlertBanner
              tone="negative"
              onRetry={() => void settingsQuery.refetch()}
              className="px-4 py-3"
            >
              {settingsQuery.error instanceof Error
                ? settingsQuery.error.message
                : "Failed to load vault settings."}
            </AlertBanner>
          )}

          <TabsContent value="general" className="mt-0">
            {draft ? (
              <GeneralSettingsTab
                draft={draft}
                lockDateInput={lockDateInput}
                currencyOptions={currencyOptions}
                currenciesLoading={currenciesQuery.isLoading}
                isDirty={isGeneralDirty}
                isSaving={isSaving}
                settingsError={tabErrors.general}
                dirtySummary={dirtySummary}
                updateDraft={(key, value) => updateTabDraft("general", key, value)}
                onLockDateInputChange={(next) => {
                  setLockDateInput(next);
                  setTabErrors((prev) => (prev.general ? { ...prev, general: null } : prev));
                }}
                onSubmit={(event) => handleSaveTabSettings("general", event)}
              />
            ) : settingsQuery.isLoading ? (
              <LoadingState framed label="Loading vault settings..." />
            ) : null}
          </TabsContent>

          <TabsContent value="security" className="mt-0">
            <SecuritySettingsTab
              draft={draft}
              isDirty={isSecurityDirty}
              isSaving={isSaving}
              settingsError={tabErrors.security}
              dirtySummary={dirtySummary}
              updateDraft={(key, value) => updateTabDraft("security", key, value)}
              onSubmitSettings={(event) => handleSaveTabSettings("security", event)}
            />
          </TabsContent>

          <TabsContent value="rules" className="mt-0">
            <AutomationRulesPanel />
          </TabsContent>

          <TabsContent value="tags" className="mt-0 space-y-[var(--space-section-gap)]">
            <TagManagerPanel />
            <AuditLogPanel />
          </TabsContent>

          <TabsContent value="portability" className="mt-0">
            <PortabilityPanel />
          </TabsContent>

          <TabsContent value="interface" className="mt-0">
            <InterfaceSettingsTab
              draft={draft}
              isDirty={isInterfaceDirty}
              isSaving={isSaving}
              settingsError={tabErrors.interface}
              dirtySummary={dirtySummary}
              updateDraft={(key, value) => updateTabDraft("interface", key, value)}
              onSubmit={(event) => handleSaveTabSettings("interface", event)}
            />
          </TabsContent>
        </PageBody>
      </Tabs>
    </PageFrame>
  );
}
