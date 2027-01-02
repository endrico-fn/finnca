import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Badge } from "@/components/ui";
import { FinncaIpcError } from "@/lib/api";
import { commands } from "@/lib/bindings";
import { cn } from "@/lib/cn";
import { formatCountdown } from "@/lib/format";
import { modifierGlyph } from "@/lib/platform";
import { vaultTelemetryQueryKey } from "@/lib/queryKeys";
import { useSessionStore } from "@/stores/sessionStore";
import { useUiStore } from "@/stores/uiStore";
import { useUpdaterStore } from "@/stores/updaterStore";

export interface StatuslineProps {
  booksBalanced?: boolean;
  className?: string;
}

export function Statusline({ booksBalanced, className }: StatuslineProps) {
  const status = useSessionStore((state) => state.status);
  const session = useSessionStore((state) => state.session);
  const warningSeconds = useSessionStore((state) => state.warningSeconds);
  const lastActivityAt = useSessionStore((state) => state.lastActivityAt);
  const privacyMode = useUiStore((state) => state.privacyMode);
  const setCommandPaletteOpen = useUiStore((state) => state.setCommandPaletteOpen);
  const currentVersion = useUpdaterStore((state) => state.currentVersion);
  const updaterStatus = useUpdaterStore((state) => state.status);
  const availableUpdate = useUpdaterStore((state) => state.availableUpdate);
  const downloadedBytes = useUpdaterStore((state) => state.downloadedBytes);
  const totalBytes = useUpdaterStore((state) => state.totalBytes);
  const setUpdateDialogOpen = useUpdaterStore((state) => state.setDialogOpen);

  const updatePct =
    totalBytes && totalBytes > 0
      ? Math.min(100, Math.round((downloadedBytes / totalBytes) * 100))
      : null;

  const timeoutSeconds = session?.timeoutSeconds ?? 0;
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (status !== "unlocked" || timeoutSeconds <= 0 || warningSeconds !== null) {
      return;
    }
    setNowMs(Date.now());
    const intervalId = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1_000);
    return () => {
      window.clearInterval(intervalId);
    };
  }, [status, timeoutSeconds, warningSeconds]);

  const telemetryQuery = useQuery({
    queryKey: vaultTelemetryQueryKey(session?.vaultId),
    enabled: status === "unlocked" && Boolean(session?.vaultId),
    staleTime: 10_000,
    queryFn: async () => {
      let result: Awaited<ReturnType<typeof commands.getVaultTelemetry>> | undefined;
      try {
        result = await commands.getVaultTelemetry();
      } catch {
        return null;
      }
      if (!result) {
        return null;
      }
      if (result.status === "error") {
        if (result.error.code === "VaultLocked") {
          throw new FinncaIpcError(result.error);
        }
        return null;
      }
      return result.data;
    },
  });

  const liveAccountCount = telemetryQuery.data?.accountCount ?? session?.accountCount ?? 0;
  const liveBooksBalanced = telemetryQuery.data?.booksBalanced ?? null;
  const resolvedBooksBalanced: boolean | null =
    booksBalanced === false ? false : (liveBooksBalanced ?? booksBalanced ?? null);

  const elapsedSeconds =
    lastActivityAt !== null ? Math.max(0, Math.floor((nowMs - lastActivityAt) / 1_000)) : 0;
  const remainingSeconds = Math.max(0, timeoutSeconds - elapsedSeconds);

  const timeoutLabel =
    timeoutSeconds === 0 ? "AUTO-LOCK: OFF" : `TIMEOUT: ${formatCountdown(remainingSeconds)}`;

  return (
    <footer
      className={cn(
        "flex h-[var(--spacing-statusline)] shrink-0 items-center justify-between overflow-hidden border-t border-hairline bg-surface font-mono text-label leading-none text-ink-muted tabular-nums select-none",
        className,
      )}
    >
      <div className="flex h-full min-w-0 items-center divide-x divide-hairline overflow-hidden">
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
          {resolvedBooksBalanced === null ? (
            <span>BOOKS: UNVERIFIED</span>
          ) : resolvedBooksBalanced ? (
            <span>BOOKS: BALANCED</span>
          ) : (
            <Badge tone="negative" mono size="xs" className="py-0 text-caption leading-4">
              BOOKS: DRIFT DETECTED
            </Badge>
          )}
        </div>

        <div className="flex h-full items-center px-2.5">
          <span>ACCOUNTS: {liveAccountCount}</span>
        </div>
      </div>

      <div className="flex h-full shrink-0 items-center divide-x divide-hairline border-l border-hairline">
        {privacyMode && (
          <div className="flex h-full items-center px-2.5 text-accent">
            <span>PRIVACY ON</span>
          </div>
        )}

        {updaterStatus === "available" && availableUpdate ? (
          <button
            type="button"
            onClick={() => setUpdateDialogOpen(true)}
            className="flex h-full items-center gap-1 px-2.5 text-accent transition-colors duration-fast hover:bg-accent-subtle cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
          >
            <span>↑ v{availableUpdate.version}</span>
          </button>
        ) : updaterStatus === "downloading" || updaterStatus === "installing" ? (
          <button
            type="button"
            onClick={() => setUpdateDialogOpen(true)}
            className="flex h-full items-center gap-1 px-2.5 text-accent transition-colors duration-fast hover:bg-accent-subtle cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
          >
            <span>{updatePct !== null ? `↓ ${updatePct}%` : "↓ Updating"}</span>
          </button>
        ) : (
          <div className="hidden h-full items-center px-2.5 sm:flex">
            <span>v{currentVersion}</span>
          </div>
        )}

        <div className="flex h-full items-center px-2.5">
          {warningSeconds !== null ? (
            <Badge
              tone="warning"
              mono
              size="xs"
              data-warning="true"
              className="py-0 text-caption leading-4"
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
          className="flex h-full items-center px-2.5 text-ink-muted transition-colors duration-fast hover:bg-hover hover:text-ink cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
        >
          {modifierGlyph()}K COMMAND
        </button>
      </div>
    </footer>
  );
}
