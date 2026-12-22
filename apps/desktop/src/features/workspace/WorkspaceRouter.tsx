import { useQuery } from "@tanstack/react-query";
import { lazy, Suspense, useEffect, useRef } from "react";
import { LoadingState } from "@/components/ui";
import { commands } from "@/lib/bindings";
import { formatFinncaError } from "@/lib/format";
import { applyDensityPreference, applyMotionPreference } from "@/lib/preferences";
import { useSessionStore } from "@/stores/sessionStore";
import { useUiStore } from "@/stores/uiStore";
import { vaultSettingsQueryKey } from "./queryKeys";

const OverviewPage = lazy(() =>
  import("@/features/overview").then((module) => ({ default: module.OverviewPage })),
);
const LedgerPage = lazy(() =>
  import("@/features/ledger").then((module) => ({ default: module.LedgerPage })),
);
const AccountsPage = lazy(() =>
  import("@/features/accounts").then((module) => ({ default: module.AccountsPage })),
);
const ReportsPage = lazy(() =>
  import("@/features/reports").then((module) => ({ default: module.ReportsPage })),
);
const PlanningPage = lazy(() =>
  import("@/features/planning").then((module) => ({ default: module.PlanningPage })),
);
const CurrenciesPage = lazy(() =>
  import("@/features/currencies").then((module) => ({ default: module.CurrenciesPage })),
);
const SettingsView = lazy(() =>
  import("./SettingsView").then((module) => ({ default: module.SettingsView })),
);

export function WorkspaceRouter() {
  const activeRoute = useUiStore((state) => state.activeRoute);
  const setPrivacyMode = useUiStore((state) => state.setPrivacyMode);
  const setDateFormat = useUiStore((state) => state.setDateFormat);
  const setAnimationLevel = useUiStore((state) => state.setAnimationLevel);
  const setDensity = useUiStore((state) => state.setDensity);
  const session = useSessionStore((state) => state.session);

  const syncedVaultIdRef = useRef<string | null>(null);
  const prevVaultIdRef = useRef<string | null>(session?.vaultId ?? null);

  useEffect(() => {
    const nextVaultId = session?.vaultId ?? null;
    if (prevVaultIdRef.current !== nextVaultId) {
      prevVaultIdRef.current = nextVaultId;
      const uiState = useUiStore.getState();
      uiState.closeEntryComposer();
      uiState.clearCreateAccountRequest();
      uiState.closeAccountRegister();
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
    applyDensityPreference(settingsQuery.data.density);
    setAnimationLevel(settingsQuery.data.animationLevel);
    setDensity(settingsQuery.data.density);
    setDateFormat(settingsQuery.data.dateFormat);
    if (syncedVaultIdRef.current !== session.vaultId) {
      syncedVaultIdRef.current = session.vaultId;
      setPrivacyMode(settingsQuery.data.privacyModeDefault);
    }
  }, [session, setAnimationLevel, setDateFormat, setDensity, setPrivacyMode, settingsQuery.data]);

  if (!session) {
    return null;
  }

  const resolvedBaseCurrency = settingsQuery.data?.baseCurrency ?? session.baseCurrency;

  const routeContent = (() => {
    switch (activeRoute) {
      case "overview":
        return <OverviewPage key={session.vaultId} />;
      case "ledger":
        return <LedgerPage key={session.vaultId} baseCurrency={resolvedBaseCurrency} />;
      case "accounts":
        return <AccountsPage key={session.vaultId} baseCurrency={resolvedBaseCurrency} />;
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
  })();

  return (
    <Suspense fallback={<LoadingState label="Loading workspace..." />}>{routeContent}</Suspense>
  );
}
