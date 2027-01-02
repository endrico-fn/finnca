import { Loader2 } from "lucide-react";
import { AuthTitlebar, LockCurtain } from "@/components/shell";
import { ToastViewport } from "@/components/ui";
import { useSessionStore } from "@/stores/sessionStore";
import { useUiStore } from "@/stores/uiStore";
import { RegisterVault } from "./RegisterVault";
import { UnlockVault } from "./UnlockVault";
import { VaultManagerModal } from "./VaultManagerModal";

export interface VaultGateProps {
  hideToastViewport?: boolean;
  hideVaultManager?: boolean;
}

export function VaultGate({ hideToastViewport = false, hideVaultManager = false }: VaultGateProps) {
  const status = useSessionStore((state) => state.status);
  const lockReason = useSessionStore((state) => state.lockReason);
  const setVaultManagerOpen = useUiStore((state) => state.setVaultManagerOpen);

  const openImportModal = () => {
    setVaultManagerOpen(true, "import");
  };

  const renderContent = () => {
    if (status === "booting") {
      return (
        <div className="flex h-screen w-screen flex-col overflow-hidden bg-canvas text-ink">
          <AuthTitlebar statusLabel="INITIALIZING" statusTone="neutral" statusPulse />

          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6">
            <Loader2 aria-hidden="true" className="h-5 w-5 animate-spin text-accent" />
            <p className="font-mono text-xs text-ink-muted">
              Verifying encrypted vault registry...
            </p>
          </div>
        </div>
      );
    }

    if (status === "register") {
      return (
        <div className="flex h-screen w-screen flex-col overflow-hidden bg-canvas text-ink">
          <AuthTitlebar statusLabel="NEW VAULT" statusTone="accent" />

          <main className="flex min-h-0 flex-1 flex-col overflow-hidden bg-canvas">
            <RegisterVault onOpenExistingVault={openImportModal} />
          </main>
        </div>
      );
    }

    return (
      <LockCurtain lockReason={lockReason}>
        <UnlockVault lockReason={lockReason} />
      </LockCurtain>
    );
  };

  return (
    <>
      {renderContent()}
      {!hideVaultManager && <VaultManagerModal />}
      {!hideToastViewport && <ToastViewport />}
    </>
  );
}
