import { ChevronDown, Eye, EyeOff, Lock, Search, ShieldCheck } from "lucide-react";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui";
import { performManualLock } from "@/hooks/useSessionBridge";
import { cn } from "@/lib/cn";
import { useSessionStore } from "@/stores/sessionStore";
import { useUiStore } from "@/stores/uiStore";
import { BrandMark } from "./BrandMark";
import { WindowControls } from "./WindowControls";

export interface TopbarProps {
  onLock?: () => void | Promise<void>;
  className?: string;
}

/**
 * Frameless 36px utilitarian application topbar with brand mark, active vault
 * selector, command palette trigger, privacy toggle, manual lock, and native window controls.
 */
export function Topbar({ onLock, className }: TopbarProps) {
  const status = useSessionStore((state) => state.status);
  const session = useSessionStore((state) => state.session);
  const privacyMode = useUiStore((state) => state.privacyMode);
  const togglePrivacyMode = useUiStore((state) => state.togglePrivacyMode);
  const setCommandPaletteOpen = useUiStore((state) => state.setCommandPaletteOpen);
  const setVaultManagerOpen = useUiStore((state) => state.setVaultManagerOpen);
  const requestQuickEntry = useUiStore((state) => state.requestQuickEntry);

  const handleLock = () => {
    if (onLock) {
      void onLock();
    } else {
      void performManualLock();
    }
  };

  return (
    <TooltipProvider>
      <header
        data-tauri-drag-region
        className={cn(
          "grid h-9 shrink-0 grid-cols-[1fr_auto_1fr] items-center gap-3 border-b border-hairline bg-surface px-2.5 select-none",
          className,
        )}
      >
        <div data-tauri-drag-region className="flex min-w-0 items-center gap-2">
          <div className="flex items-center gap-1.5 pl-0.5">
            <BrandMark size={16} />
            <span className="text-xs font-semibold tracking-tight text-ink">Finnca</span>
          </div>

          {status === "unlocked" && (
            <>
              <span aria-hidden="true" className="h-3.5 w-px bg-hairline-strong" />
              <button
                type="button"
                aria-label="Manage vaults"
                onClick={() => setVaultManagerOpen(true)}
                className="inline-flex h-6 max-w-[180px] items-center gap-1.5 rounded-sm border border-hairline-strong bg-elevated px-2 text-[11px] font-medium text-ink-secondary transition-colors duration-100 hover:border-ink-subtle hover:bg-hover hover:text-ink cursor-pointer"
              >
                <ShieldCheck aria-hidden="true" className="h-3 w-3 shrink-0 text-accent" />
                <span className="truncate">{session?.vaultName ?? "Vault"}</span>
                <ChevronDown aria-hidden="true" className="h-3 w-3 shrink-0 text-ink-muted" />
              </button>
            </>
          )}
        </div>

        <button
          type="button"
          aria-label="Open command palette"
          onClick={() => setCommandPaletteOpen(true)}
          className="inline-flex h-6 w-64 items-center justify-between gap-2 rounded-sm border border-hairline-strong bg-canvas px-2 text-[11px] text-ink-muted transition-colors duration-100 hover:border-ink-subtle hover:text-ink-secondary cursor-pointer"
        >
          <span className="inline-flex items-center gap-1.5 truncate">
            <Search aria-hidden="true" className="h-3 w-3 shrink-0 text-ink-subtle" />
            <span>Search or command...</span>
          </span>
          <kbd className="inline-flex h-4 items-center rounded-xs border border-hairline-strong bg-surface px-1 font-mono text-[10px] leading-none text-ink-muted">
            Ctrl K
          </kbd>
        </button>

        <div data-tauri-drag-region className="flex items-center justify-end gap-1">
          {status === "unlocked" && (
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  aria-label="New Journal Entry"
                  onClick={requestQuickEntry}
                  className="mr-0.5 inline-flex h-6 items-center gap-1.5 rounded-sm border border-accent-border bg-accent-subtle px-2 text-[11px] font-medium text-accent transition-colors duration-100 hover:bg-accent/20 cursor-pointer"
                >
                  <span>+ New</span>
                  <kbd className="inline-flex h-4 min-w-4 items-center justify-center rounded-xs border border-accent-border bg-canvas/80 px-1 font-mono text-[10px] leading-none text-accent">
                    N
                  </kbd>
                </button>
              </TooltipTrigger>
              <TooltipContent shortcut="N">New Journal Entry</TooltipContent>
            </Tooltip>
          )}

          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label="Toggle privacy mode"
                aria-pressed={privacyMode}
                onClick={togglePrivacyMode}
                className={cn(
                  "inline-flex h-7 w-7 items-center justify-center rounded-xs border transition-colors duration-100 cursor-pointer",
                  privacyMode
                    ? "border-accent-border bg-accent-subtle text-accent"
                    : "border-transparent bg-transparent text-ink-muted hover:border-hairline hover:bg-hover hover:text-ink",
                )}
              >
                {privacyMode ? (
                  <EyeOff aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={1.5} />
                ) : (
                  <Eye aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={1.5} />
                )}
              </button>
            </TooltipTrigger>
            <TooltipContent shortcut={["Ctrl", "Shift", "P"]}>
              {privacyMode ? "Disable privacy mode" : "Enable privacy mode"}
            </TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label="Lock vault"
                onClick={handleLock}
                className="inline-flex h-7 items-center gap-1.5 rounded-xs border border-transparent px-2 text-[11px] font-medium text-ink-secondary transition-colors duration-100 hover:border-hairline-strong hover:bg-hover hover:text-ink cursor-pointer"
              >
                <Lock aria-hidden="true" className="h-3.5 w-3.5 text-ink-muted" strokeWidth={1.5} />
                <span>Lock</span>
              </button>
            </TooltipTrigger>
            <TooltipContent shortcut={["Ctrl", "L"]}>Lock vault</TooltipContent>
          </Tooltip>

          <span aria-hidden="true" className="mx-0.5 h-3.5 w-px bg-hairline-strong" />

          <WindowControls />
        </div>
      </header>
    </TooltipProvider>
  );
}
