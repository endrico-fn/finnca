import { QueryClientContext, useQuery } from "@tanstack/react-query";
import { useContext } from "react";
import { Badge } from "@/components/ui";
import { ACCOUNTS_QUERY_KEY } from "@/features/accounts/queryKeys";
import { LEDGER_QUERY_KEY } from "@/features/ledger/queryKeys";
import { commands } from "@/lib/bindings";
import { cn } from "@/lib/cn";
import { formatCountdown } from "@/lib/format";
import { queryClient as sharedQueryClient } from "@/lib/queryClient";
import { useSessionStore } from "@/stores/sessionStore";
import { useUiStore } from "@/stores/uiStore";

export interface StatuslineProps {
  booksBalanced?: boolean;
  className?: string;
}

/**
 * Persistent 24px monospace telemetry statusline showing encryption state,
 * reporting currency, live ledger integrity, live account count, privacy mode,
 * and inactivity countdown.
 */
export function Statusline({ booksBalanced, className }: StatuslineProps) {
  const status = useSessionStore((state) => state.status);
  const session = useSessionStore((state) => state.session);
  const warningSeconds = useSessionStore((state) => state.warningSeconds);
  const privacyMode = useUiStore((state) => state.privacyMode);
  const setCommandPaletteOpen = useUiStore((state) => state.setCommandPaletteOpen);

  const contextQueryClient = useContext(QueryClientContext);
  const activeQueryClient = contextQueryClient ?? sharedQueryClient;

  const accountsTelemetryQuery = useQuery(
    {
      queryKey: [...ACCOUNTS_QUERY_KEY, "telemetry", session?.vaultId ?? null] as const,
      enabled: status === "unlocked" && Boolean(session?.vaultId),
      staleTime: 10_000,
      queryFn: async () => {
        try {
          const result = await commands.listAccounts({
            accountType: null,
            search: null,
            includeArchived: false,
            includeSystem: false,
          });
          if (result?.status === "ok") {
            return result.data.length;
          }
        } catch {
          // Non-Tauri or unmocked shell test fallback.
        }
        return null;
      },
    },
    activeQueryClient,
  );

  const entriesTelemetryQuery = useQuery(
    {
      queryKey: [...LEDGER_QUERY_KEY, "telemetry", session?.vaultId ?? null] as const,
      enabled: status === "unlocked" && Boolean(session?.vaultId),
      staleTime: 10_000,
      queryFn: async () => {
        try {
          const result = await commands.queryEntries({
            search: null,
            accountPathPrefix: null,
            currencyCode: null,
            status: null,
            reconcileState: null,
            tagName: null,
            dateFrom: null,
            dateTo: null,
            limit: 1,
            offset: 0,
          });
          if (result?.status === "ok") {
            return result.data.booksBalanced;
          }
        } catch {
          // Non-Tauri or unmocked shell test fallback.
        }
        return null;
      },
    },
    activeQueryClient,
  );

  const liveAccountCount = accountsTelemetryQuery.data ?? session?.accountCount ?? 0;
  const liveBooksBalanced = entriesTelemetryQuery.data ?? null;
  const resolvedBooksBalanced =
    booksBalanced === false ? false : (liveBooksBalanced ?? booksBalanced ?? true);

  const timeoutLabel =
    session?.timeoutSeconds === 0
      ? "AUTO-LOCK: OFF"
      : `TIMEOUT: ${formatCountdown(session?.timeoutSeconds ?? 0)}`;

  return (
    <footer
      className={cn(
        "flex h-6 shrink-0 items-center justify-between border-t border-hairline bg-surface font-mono text-[11px] leading-none text-ink-muted tabular-nums select-none",
        className,
      )}
    >
      <div className="flex h-full min-w-0 items-center divide-x divide-hairline">
        <div className="flex h-full items-center gap-1.5 px-2.5 text-ink-secondary">
          <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent" />
          <span>AES-256 UNLOCKED</span>
        </div>

        <div className="flex h-full items-center px-2.5">
          <span>BASE: {session?.baseCurrency ?? "—"}</span>
        </div>

        <div
          className={cn(
            "flex h-full items-center px-2.5",
            resolvedBooksBalanced && "text-positive",
          )}
        >
          {resolvedBooksBalanced ? (
            <span>BOOKS: BALANCED</span>
          ) : (
            <Badge tone="negative" mono size="xs" className="py-0 text-[10px] leading-4">
              BOOKS: DRIFT DETECTED
            </Badge>
          )}
        </div>

        <div className="flex h-full items-center px-2.5">
          <span>ACCOUNTS: {liveAccountCount}</span>
        </div>
      </div>

      <div className="flex h-full items-center divide-x divide-hairline border-l border-hairline">
        {privacyMode && (
          <div className="flex h-full items-center px-2.5 text-accent">
            <span>PRIVACY ON</span>
          </div>
        )}

        <div className="flex h-full items-center px-2.5">
          {warningSeconds !== null ? (
            <Badge
              tone="warning"
              mono
              size="xs"
              data-warning="true"
              className="py-0 text-[10px] leading-4"
            >
              LOCK IN {formatCountdown(warningSeconds)}
            </Badge>
          ) : (
            <span>{timeoutLabel}</span>
          )}
        </div>

        <button
          type="button"
          onClick={() => setCommandPaletteOpen(true)}
          className="flex h-full items-center px-2.5 text-ink-muted transition-colors duration-100 hover:bg-hover hover:text-ink cursor-pointer"
        >
          ^K COMMAND
        </button>
      </div>
    </footer>
  );
}
