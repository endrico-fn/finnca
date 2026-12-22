import { useQuery } from "@tanstack/react-query";
import { FolderCog, RotateCcw } from "lucide-react";
import { type FormEvent, useEffect, useMemo, useState } from "react";
import { PageBody, PageFrame, PageHeader, PageToolbar } from "@/components/shell";
import { AlertBanner, Button, Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui";
import { commands, type VaultSettings_Serialize } from "@/lib/bindings";
import {
  currenciesCatalogQueryKey,
  fetchCurrenciesFromIpc,
  toCurrencyComboboxOptions,
} from "@/lib/currencies";
import { isValidIsoDate } from "@/lib/dates";
import { formatFinncaError } from "@/lib/format";
import { applyDensityPreference, applyMotionPreference } from "@/lib/preferences";
import { queryClient } from "@/lib/queryClient";
import {
  ACCOUNTS_QUERY_KEY,
  CURRENCIES_QUERY_KEY,
  FX_QUERY_KEY,
  PLANNING_QUERY_KEY,
  REPORTS_QUERY_KEY,
} from "@/lib/queryKeys";
import { useSessionStore } from "@/stores/sessionStore";
import { useUiStore } from "@/stores/uiStore";
import { AuditLogPanel } from "./AuditLogPanel";
import { AutomationRulesPanel } from "./AutomationRulesPanel";
import { GeneralSettingsTab } from "./GeneralSettingsTab";
import { InterfaceSettingsTab } from "./InterfaceSettingsTab";
import { PortabilityPanel } from "./PortabilityPanel";
import { vaultSettingsQueryKey } from "./queryKeys";
import { SecuritySettingsTab } from "./SecuritySettingsTab";
import { TagManagerPanel } from "./TagManagerPanel";

type SettingsTab = "general" | "security" | "rules" | "tags" | "portability" | "interface";

export function SettingsView() {
  const session = useSessionStore((state) => state.session);
  const setUnlocked = useSessionStore((state) => state.setUnlocked);
  const setVaultManagerOpen = useUiStore((state) => state.setVaultManagerOpen);
  const setDateFormat = useUiStore((state) => state.setDateFormat);
  const setAnimationLevel = useUiStore((state) => state.setAnimationLevel);
  const setDensity = useUiStore((state) => state.setDensity);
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

  useEffect(() => {
    if (settingsQuery.data && !isDirty) {
      setDraft(settingsQuery.data);
      setLockDateInput(settingsQuery.data.lockBeforeDate ?? "");
      applyMotionPreference(settingsQuery.data.animationLevel);
      applyDensityPreference(settingsQuery.data.density);
      setAnimationLevel(settingsQuery.data.animationLevel);
      setDateFormat(settingsQuery.data.dateFormat);
      setDensity(settingsQuery.data.density);
    }
  }, [isDirty, setAnimationLevel, setDateFormat, setDensity, settingsQuery.data]);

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
        queryClient.invalidateQueries({ queryKey: REPORTS_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: FX_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: CURRENCIES_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: ACCOUNTS_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: PLANNING_QUERY_KEY }),
      ]);
      setDraft(result.data);
      setLockDateInput(result.data.lockBeforeDate ?? "");
      setIsDirty(false);
      applyMotionPreference(result.data.animationLevel);
      applyDensityPreference(result.data.density);
      setAnimationLevel(result.data.animationLevel);
      setDateFormat(result.data.dateFormat);
      setDensity(result.data.density);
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
        <PageToolbar innerClassName="overflow-x-auto">
          <TabsList variant="segmented" aria-label="Settings categories" className="h-7 p-0.5">
            <TabsTrigger value="general" className="h-6 px-2.5 text-label">
              General & Accounting
            </TabsTrigger>
            <TabsTrigger value="security" className="h-6 px-2.5 text-label">
              Security & Vault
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
              Interface & Shortcuts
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
            {draft && (
              <GeneralSettingsTab
                draft={draft}
                lockDateInput={lockDateInput}
                currencyOptions={currencyOptions}
                currenciesLoading={currenciesQuery.isLoading}
                isDirty={isDirty}
                isSaving={isSaving}
                settingsError={settingsError}
                updateDraft={updateDraft}
                onLockDateInputChange={(next) => {
                  setLockDateInput(next);
                  setIsDirty(true);
                  setSettingsError(null);
                }}
                onSubmit={handleSaveSettings}
              />
            )}
          </TabsContent>

          <TabsContent value="security" className="mt-0">
            <SecuritySettingsTab
              draft={draft}
              isDirty={isDirty}
              isSaving={isSaving}
              settingsError={settingsError}
              updateDraft={updateDraft}
              onSubmitSettings={handleSaveSettings}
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
              isDirty={isDirty}
              isSaving={isSaving}
              settingsError={settingsError}
              updateDraft={updateDraft}
              onSubmit={handleSaveSettings}
            />
          </TabsContent>
        </PageBody>
      </Tabs>
    </PageFrame>
  );
}
