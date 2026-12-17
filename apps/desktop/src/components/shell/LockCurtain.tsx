import { Lock } from "lucide-react";
import { motion } from "motion/react";
import type { ReactNode } from "react";
import { Status } from "@/components/ui";
import type { LockReason } from "@/lib/bindings";
import { cn } from "@/lib/cn";
import { DURATION_CURTAIN, EASE_OUT_EXPO } from "@/lib/motion";
import { useSessionStore } from "@/stores/sessionStore";
import { BrandMark } from "./BrandMark";
import { formatLockReason } from "./navigation";
import { WindowControls } from "./WindowControls";

export interface LockCurtainProps {
  children?: ReactNode;
  lockReason?: LockReason | null;
  className?: string;
}

/**
 * Full-screen 240ms obsidian lock curtain displayed whenever the vault is not
 * unlocked, preserving frameless window drag & controls while unmounting all
 * sensitive ledger DOM.
 */
export function LockCurtain({ children, lockReason, className }: LockCurtainProps) {
  const storeLockReason = useSessionStore((state) => state.lockReason);
  const vaults = useSessionStore((state) => state.vaults);
  const activeVaultId = useSessionStore((state) => state.activeVaultId);

  const resolvedReason = lockReason !== undefined ? lockReason : storeLockReason;
  const activeVault = vaults.find((vault) => vault.id === activeVaultId) ?? vaults[0];

  return (
    <motion.div
      role="region"
      aria-label="Locked vault screen"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: DURATION_CURTAIN, ease: EASE_OUT_EXPO }}
      className={cn("fixed inset-0 z-40 flex flex-col bg-canvas text-ink select-none", className)}
    >
      <header
        data-tauri-drag-region
        className="flex h-9 shrink-0 items-center justify-between border-b border-hairline bg-surface px-2.5"
      >
        <div data-tauri-drag-region className="flex items-center gap-2 pl-0.5">
          <BrandMark size={16} />
          <span className="text-xs font-semibold tracking-tight text-ink">Finnca</span>
          <span aria-hidden="true" className="h-3.5 w-px bg-hairline-strong" />
          <Status tone="neutral" label="LOCKED" />
        </div>

        <WindowControls />
      </header>

      <div className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto p-6">
        <div className="w-full max-w-md">
          <div className="mb-5 flex flex-col items-center text-center">
            <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-xs border border-hairline-strong bg-surface text-accent">
              <Lock aria-hidden="true" className="h-4 w-4" strokeWidth={1.5} />
            </div>
            <h1 className="text-sm font-semibold tracking-tight text-ink">
              {activeVault ? activeVault.name : "Encrypted Vault"}
            </h1>
            <p className="mt-1 text-xs text-ink-muted">{formatLockReason(resolvedReason)}</p>
          </div>

          {children ?? (
            <div className="rounded-xs border border-hairline bg-surface p-5 text-center">
              <p className="text-xs text-ink-secondary">
                All decrypted ledger memory and cached queries have been wiped.
              </p>
              <p className="mt-1 font-mono text-[11px] text-ink-muted">
                Verify your master passphrase to unlock this vault.
              </p>
            </div>
          )}
        </div>
      </div>
    </motion.div>
  );
}
