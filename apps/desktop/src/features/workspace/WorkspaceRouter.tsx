import { useQuery } from "@tanstack/react-query";
import { Coins, FolderCog, type LucideIcon, Settings, ShieldCheck, Target } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Badge, Button, Panel, PanelBody, PanelHeader, Status } from "@/components/ui";
import { AccountsPage } from "@/features/accounts";
import { CurrenciesPage } from "@/features/currencies";
import { LedgerPage } from "@/features/ledger";
import { OverviewPage } from "@/features/overview";
import { ReportsPage } from "@/features/reports";
import { type AccountingPolicy, commands } from "@/lib/bindings";
import { formatCountdown, formatFinncaError } from "@/lib/format";
import { useSessionStore } from "@/stores/sessionStore";
import { type AppRoute, useUiStore } from "@/stores/uiStore";
import { applyMotionPreference, SettingsView } from "./SettingsView";

interface RouteMeta {
  tag: string;
  title: string;
  description: string;
  emptyHeading: string;
  emptyBody: string;
  icon: LucideIcon;
}

const ROUTE_METADATA: Record<Extract<AppRoute, "planning">, RouteMeta> = {
  planning: {
    tag: "WORKBENCH // PLANNING",
    title: "Planning",
    description: "Multi-currency envelopes, recurring schedules, and reserve tracking.",
    emptyHeading: "Planning Workbench Ready",
    emptyBody:
      "Budget envelopes and recurring journal rules attach cleanly to your chart of accounts without distorting core ledger balances.",
    icon: Target,
  },
};

function formatPolicyLabel(policy?: AccountingPolicy): string {
  if (!policy) {
    return "Standard";
  }
  return policy === "StrictAudit" ? "Strict Audit" : "Flexible Personal";
}

/**
 * Primary unlocked workspace router switching across live Overview, Ledger,
 * Accounts, Reports, Currencies & FX Desk, Settings, and Planning views.
 */
export function WorkspaceRouter() {
  const activeRoute = useUiStore((state) => state.activeRoute);
  const setActiveRoute = useUiStore((state) => state.setActiveRoute);
  const setPrivacyMode = useUiStore((state) => state.setPrivacyMode);
  const setVaultManagerOpen = useUiStore((state) => state.setVaultManagerOpen);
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
    queryKey: ["vault-settings", session?.vaultId] as const,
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

  if (activeRoute === "settings") {
    return <SettingsView key={session.vaultId} />;
  }

  const resolvedBaseCurrency = settingsQuery.data?.baseCurrency ?? session.baseCurrency;
  const resolvedTimeoutSeconds = settingsQuery.data?.timeoutSeconds ?? session.timeoutSeconds;

  if (activeRoute === "overview") {
    return <OverviewPage key={session.vaultId} />;
  }

  if (activeRoute === "reports") {
    return <ReportsPage key={session.vaultId} />;
  }

  if (activeRoute === "currencies") {
    return <CurrenciesPage key={session.vaultId} baseCurrency={resolvedBaseCurrency} />;
  }

  if (activeRoute === "accounts") {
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
  }

  if (activeRoute === "ledger") {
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
  }

  const meta = ROUTE_METADATA[activeRoute];
  const RouteIcon = meta.icon;

  const telemetryCards = [
    { label: "Active Vault", value: session.vaultName, mono: false },
    { label: "Base Currency", value: resolvedBaseCurrency, mono: true },
    { label: "Accounts Seeded", value: String(session.accountCount), mono: true },
    {
      label: "Accounting Policy",
      value: formatPolicyLabel(settingsQuery.data?.accountingPolicy),
      mono: false,
    },
    {
      label: "Session Timeout",
      value: resolvedTimeoutSeconds === 0 ? "Never" : formatCountdown(resolvedTimeoutSeconds),
      mono: true,
    },
    { label: "Encryption", value: "SQLCipher AES-256 + Argon2id", mono: true },
  ];

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-5 px-6 py-5">
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-hairline pb-4">
        <div>
          <p className="font-mono text-[10px] uppercase tracking-[0.08em] text-ink-muted">
            {meta.tag}
          </p>
          <h1 className="mt-1 text-base font-semibold tracking-tight text-ink">{meta.title}</h1>
          <p className="mt-0.5 text-xs text-ink-muted">{meta.description}</p>
        </div>

        <div className="flex items-center gap-2">
          <Status tone="positive" label="VAULT UNLOCKED" />
          <Badge tone="accent" mono>
            {resolvedBaseCurrency}
          </Badge>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {telemetryCards.map((card) => (
          <Panel key={card.label} className="px-4 py-3">
            <div className="font-mono text-[10px] uppercase tracking-wider text-ink-muted">
              {card.label}
            </div>
            <div
              className={
                card.mono
                  ? "mt-1 truncate font-mono text-sm font-medium text-ink tabular-nums"
                  : "mt-1 truncate text-sm font-medium text-ink"
              }
            >
              {card.value}
            </div>
          </Panel>
        ))}
      </div>

      <Panel>
        <PanelHeader
          title={
            <span className="inline-flex items-center gap-2">
              <RouteIcon aria-hidden="true" className="h-4 w-4 text-accent" strokeWidth={1.5} />
              <span>{meta.emptyHeading}</span>
            </span>
          }
          description={
            <span title={session.filePath} className="block truncate font-mono text-[11px]">
              {session.filePath}
            </span>
          }
          actions={
            <Badge tone="neutral" mono size="xs">
              PHASE 4 PLANNED
            </Badge>
          }
        />
        <PanelBody className="space-y-4">
          <p className="max-w-2xl text-xs leading-relaxed text-ink-secondary">{meta.emptyBody}</p>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="primary"
              size="sm"
              leftIcon={<Settings className="h-3.5 w-3.5" />}
              onClick={() => setActiveRoute("settings")}
            >
              Open Vault Settings
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              leftIcon={<Coins className="h-3.5 w-3.5" />}
              onClick={() => setActiveRoute("currencies")}
            >
              Open FX Desk
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              leftIcon={<FolderCog className="h-3.5 w-3.5" />}
              onClick={() => setVaultManagerOpen(true)}
            >
              Manage Vaults
            </Button>
            <span className="ml-auto inline-flex items-center gap-1.5 font-mono text-[11px] text-ink-muted">
              <ShieldCheck aria-hidden="true" className="h-3.5 w-3.5 text-accent" />
              <span>Zero plaintext disk leakage</span>
            </span>
          </div>
        </PanelBody>
      </Panel>
    </div>
  );
}
