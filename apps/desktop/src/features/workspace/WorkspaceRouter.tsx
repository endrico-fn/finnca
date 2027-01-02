import { m } from "motion/react";
import { lazy, Suspense, useEffect, useRef } from "react";
import { LoadingState } from "@/components/ui";
import { useVaultSettings } from "@/hooks/useVaultQueries";
import { FINNCA_PAGE_TRANSITION } from "@/lib/motion";
import { applyDensityPreference, applyMotionPreference } from "@/lib/preferences";
import { useSessionStore } from "@/stores/sessionStore";
import { useUiStore } from "@/stores/uiStore";

const loadOverviewPage = () =>
  import("@/features/overview").then((module) => ({ default: module.OverviewPage }));
const loadLedgerPage = () =>
  import("@/features/ledger").then((module) => ({ default: module.LedgerPage }));
const loadAccountsPage = () =>
  import("@/features/accounts").then((module) => ({ default: module.AccountsPage }));
const loadReportsPage = () =>
  import("@/features/reports").then((module) => ({ default: module.ReportsPage }));
const loadPlanningPage = () =>
  import("@/features/planning").then((module) => ({ default: module.PlanningPage }));
const loadCurrenciesPage = () =>
  import("@/features/currencies").then((module) => ({ default: module.CurrenciesPage }));
const loadSettingsView = () =>
  import("./SettingsView").then((module) => ({ default: module.SettingsView }));

const OverviewPage = lazy(loadOverviewPage);
const LedgerPage = lazy(loadLedgerPage);
const AccountsPage = lazy(loadAccountsPage);
const ReportsPage = lazy(loadReportsPage);
const PlanningPage = lazy(loadPlanningPage);
const CurrenciesPage = lazy(loadCurrenciesPage);
const SettingsView = lazy(loadSettingsView);

const ROUTE_PRELOADERS: ReadonlyArray<() => Promise<unknown>> = [
  loadOverviewPage,
  loadLedgerPage,
  loadAccountsPage,
  loadReportsPage,
  loadPlanningPage,
  loadCurrenciesPage,
  loadSettingsView,
];

export function WorkspaceRouter() {
  const activeRoute = useUiStore((state) => state.activeRoute);
  const setPrivacyMode = useUiStore((state) => state.setPrivacyMode);
  const setDateFormat = useUiStore((state) => state.setDateFormat);
  const setAnimationLevel = useUiStore((state) => state.setAnimationLevel);
  const setDensity = useUiStore((state) => state.setDensity);
  const session = useSessionStore((state) => state.session);

  const syncedVaultIdRef = useRef<string | null>(null);
  const prevVaultIdRef = useRef<string | null>(session?.vaultId ?? null);
  const vaultId = session?.vaultId ?? null;

  useEffect(() => {
    if (!vaultId) {
      return;
    }
    const preloadRoutes = () => {
      void Promise.allSettled(ROUTE_PRELOADERS.map((loadRoute) => loadRoute()));
    };
    const idleWindow = window as Window & {
      requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number;
      cancelIdleCallback?: (handle: number) => void;
    };
    if (typeof idleWindow.requestIdleCallback === "function") {
      const handle = idleWindow.requestIdleCallback(preloadRoutes, { timeout: 1200 });
      return () => idleWindow.cancelIdleCallback?.(handle);
    }
    const timer = window.setTimeout(preloadRoutes, 250);
    return () => window.clearTimeout(timer);
  }, [vaultId]);

  useEffect(() => {
    const nextVaultId = session?.vaultId ?? null;
    if (prevVaultIdRef.current !== nextVaultId) {
      prevVaultIdRef.current = nextVaultId;
      syncedVaultIdRef.current = null;
      const uiState = useUiStore.getState();
      uiState.closeEntryComposer();
      uiState.clearCreateAccountRequest();
      uiState.closeAccountRegister();
      uiState.clearLedgerAccountPrefixFilter();
      uiState.consumeDrilldownDateRange();
      // Apply the incoming vault's privacy default synchronously (defaulting to masked if
      // settings are not yet present) so balances never flash unmasked across vault switches.
      if (nextVaultId !== null) {
        uiState.setPrivacyMode(session?.settings?.privacyModeDefault ?? true);
      }
    }
  }, [session?.vaultId, session?.settings?.privacyModeDefault]);

  const settingsQuery = useVaultSettings();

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
        return <LedgerPage key={session.vaultId} />;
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
    <Suspense fallback={<LoadingState label="Loading workspace..." />}>
      <m.div
        key={activeRoute}
        initial={{ opacity: 0, y: 4 }}
        animate={{ opacity: 1, y: 0 }}
        transition={FINNCA_PAGE_TRANSITION}
        className="flex min-h-0 flex-1 flex-col overflow-hidden"
      >
        {routeContent}
      </m.div>
    </Suspense>
  );
}
