import { Lock } from "lucide-react";
import type { ReactNode } from "react";
import type { LockReason } from "@/lib/bindings";
import { cn } from "@/lib/cn";
import { useSessionStore } from "@/stores/sessionStore";
import { AuthTitlebar } from "./AuthTitlebar";
import { formatLockReason } from "./navigation";

export interface LockCurtainProps {
  children?: ReactNode;
  lockReason?: LockReason | null;
  className?: string;
}

export function LockCurtain({ children, lockReason, className }: LockCurtainProps) {
  const storeLockReason = useSessionStore((state) => state.lockReason);
  const vaults = useSessionStore((state) => state.vaults);
  const activeVaultId = useSessionStore((state) => state.activeVaultId);

  const resolvedReason = lockReason !== undefined ? lockReason : storeLockReason;
  const activeVault = vaults.find((vault) => vault.id === activeVaultId) ?? vaults[0];

  return (
    <section
      aria-label="Locked vault screen"
      className={cn(
        "fixed inset-0 z-[var(--z-modal)] flex flex-col bg-canvas text-ink select-none",
        className,
      )}
    >
      <AuthTitlebar statusLabel="LOCKED" statusTone="neutral" />

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {children ?? (
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-6 py-6">
            <div className="mx-auto my-auto w-full max-w-md rounded-xs border border-hairline bg-surface p-6">
              <div className="flex items-center gap-3 border-b border-hairline pb-4">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xs border border-hairline-strong bg-canvas text-accent">
                  <Lock aria-hidden="true" className="h-4 w-4" strokeWidth={1.5} />
                </div>
                <div className="min-w-0">
                  <h1 className="truncate text-sm font-semibold tracking-tight text-ink">
                    {activeVault ? activeVault.name : "Encrypted Vault"}
                  </h1>
                  <p className="mt-0.5 font-mono text-label text-ink-muted">
                    {formatLockReason(resolvedReason)}
                  </p>
                </div>
              </div>

              <div className="pt-4">
                <p className="text-xs text-ink-secondary">
                  All decrypted ledger memory and cached queries have been wiped.
                </p>
                <p className="mt-1.5 font-mono text-label text-ink-muted">
                  Verify your master passphrase to unlock this vault.
                </p>
              </div>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
