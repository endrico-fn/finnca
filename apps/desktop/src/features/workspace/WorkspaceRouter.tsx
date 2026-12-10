import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { AccountsPage } from "@/features/accounts";
import { CurrenciesPage } from "@/features/currencies";
import { LedgerPage } from "@/features/ledger";
import { OverviewPage } from "@/features/overview";
import { PlanningPage } from "@/features/planning";
import { ReportsPage } from "@/features/reports";
import { commands } from "@/lib/bindings";
import { formatFinncaError } from "@/lib/format";
import { useSessionStore } from "@/stores/sessionStore";
import { useUiStore } from "@/stores/uiStore";
import { vaultSettingsQueryKey } from "./queryKeys";
import { applyMotionPreference, SettingsView } from "./SettingsView";

/**
 * Primary unlocked workspace router switching cleanly across all 7 live views:
 * Overview, Ledger, Accounts, Reports, Planning, Currencies & FX Desk, and Settings.
 */
export function WorkspaceRouter() {
  const activeRoute = useUiStore((state) => state.activeRoute);
  const setActiveRoute = useUiStore((state) => state.setActiveRoute);
  const setPrivacyMode = useUiStore((state) => state.setPrivacyMode);
  const session = useSessionStore((state) => state.session);

  const syncedVaultIdRef = useRef<string | null>(null);
  const prevVaultIdRef = useRef<string | null>(session?.vaultId ?? null);
  const [pendingLedgerEntry, setPendingLedgerEntry] = useState<{
    vaultId: string;
    entryId: string;
  } | null>(null);

  const handleInitialEntryConsumed = useCallback(() => {
    setPendingLedgerEntry(null);
  }, []);

  useEffect(() => {
    const nextVaultId = session?.vaultId ?? null;
    if (prevVaultIdRef.current !== nextVaultId) {
      prevVaultIdRef.current = nextVaultId;
      setPendingLedgerEntry(null);
      const uiState = useUiStore.getState();
      uiState.clearQuickEntryFocus();
      uiState.clearCreateAccountRequest();
      uiState.clearLedgerAccountPrefixFilter();
    }
  }, [session?.vaultId]);

  const settingsQuery = useQuery({
    queryKey: vaultSettingsQueryKey(session?.vaultId),
    enabled: Boolean(session),
    queryFn: async () => {
      const result = await commands.getSettings();
      if (result.status === "error") {
        throw new Error(formatFinncaError(result.error));
      }
      return result.data;
    },
  });

  useEffect(() => {
    if (!session) {
      syncedVaultIdRef.current = null;
      return;
    }
    if (!settingsQuery.data) {
      return;
    }
    applyMotionPreference(settingsQuery.data.animationLevel);
    if (syncedVaultIdRef.current !== session.vaultId) {
      syncedVaultIdRef.current = session.vaultId;
      setPrivacyMode(settingsQuery.data.privacyModeDefault);
    }
  }, [session, setPrivacyMode, settingsQuery.data]);

  if (!session) {
    return null;
  }

  const resolvedBaseCurrency = settingsQuery.data?.baseCurrency ?? session.baseCurrency;

  switch (activeRoute) {
    case "overview":
      return <OverviewPage key={session.vaultId} />;
    case "ledger":
      return (
        <LedgerPage
          key={session.vaultId}
          baseCurrency={resolvedBaseCurrency}
          initialEntryId={
            pendingLedgerEntry?.vaultId === session.vaultId ? pendingLedgerEntry.entryId : null
          }
          onInitialEntryConsumed={handleInitialEntryConsumed}
        />
      );
    case "accounts":
      return (
        <AccountsPage
          key={session.vaultId}
          baseCurrency={resolvedBaseCurrency}
          onOpenEntry={(entryId) => {
            setPendingLedgerEntry({ vaultId: session.vaultId, entryId });
            setActiveRoute("ledger");
          }}
        />
      );
    case "reports":
      return <ReportsPage key={session.vaultId} />;
    case "planning":
      return <PlanningPage key={session.vaultId} baseCurrency={resolvedBaseCurrency} />;
    case "currencies":
      return <CurrenciesPage key={session.vaultId} baseCurrency={resolvedBaseCurrency} />;
    case "settings":
      return <SettingsView key={session.vaultId} />;
    default: {
      const exhaustive: never = activeRoute;
      return exhaustive;
    }
  }
}
