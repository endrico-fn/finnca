import { Badge } from "@/components/ui";
import { cn } from "@/lib/cn";
import { formatCountdown } from "@/lib/format";
import { useSessionStore } from "@/stores/sessionStore";
import { useUiStore } from "@/stores/uiStore";

export interface StatuslineProps {
  booksBalanced?: boolean;
  className?: string;
}

/**
 * Persistent 24px monospace telemetry statusline showing encryption state,
 * reporting currency, ledger integrity, privacy mode, and inactivity countdown.
 */
export function Statusline({ booksBalanced = true, className }: StatuslineProps) {
  const session = useSessionStore((state) => state.session);
  const warningSeconds = useSessionStore((state) => state.warningSeconds);
  const privacyMode = useUiStore((state) => state.privacyMode);
  const setCommandPaletteOpen = useUiStore((state) => state.setCommandPaletteOpen);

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
            booksBalanced ? "text-positive" : "text-negative",
          )}
        >
          <span>{booksBalanced ? "BOOKS: BALANCED" : "BOOKS: UNBALANCED"}</span>
        </div>

        <div className="flex h-full items-center px-2.5">
          <span>ACCOUNTS: {session?.accountCount ?? 0}</span>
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
