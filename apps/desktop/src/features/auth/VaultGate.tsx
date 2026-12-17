import { Loader2 } from "lucide-react";
import { useState } from "react";
import { BrandMark, LockCurtain, WindowControls } from "@/components/shell";
import { Status, ToastViewport, TooltipProvider } from "@/components/ui";
import { useSessionStore } from "@/stores/sessionStore";
import { useUiStore } from "@/stores/uiStore";
import { RegisterVault } from "./RegisterVault";
import { UnlockVault } from "./UnlockVault";
import { VaultManagerModal, type VaultManagerView } from "./VaultManagerModal";

/**
 * Unauthenticated security gate hosting first-run vault registration or the
 * obsidian `LockCurtain` unlock surface plus the multi-vault registry modal.
 */
export function VaultGate() {
  const status = useSessionStore((state) => state.status);
  const vaults = useSessionStore((state) => state.vaults);
  const lockReason = useSessionStore((state) => state.lockReason);
  const setVaultManagerOpen = useUiStore((state) => state.setVaultManagerOpen);

  const [managerView, setManagerView] = useState<VaultManagerView>("list");

  const openImportModal = () => {
    setManagerView("import");
    setVaultManagerOpen(true);
  };

  const renderContent = () => {
    if (status === "booting") {
      return (
        <div className="flex h-screen w-screen flex-col overflow-hidden bg-canvas text-ink select-none">
          <header
            data-tauri-drag-region
            className="flex h-9 shrink-0 items-center justify-between border-b border-hairline bg-surface px-2.5"
          >
            <div data-tauri-drag-region className="flex items-center gap-2 pl-0.5">
              <BrandMark size={16} />
              <span className="text-xs font-semibold tracking-tight text-ink">Finnca</span>
              <span aria-hidden="true" className="h-3.5 w-px bg-hairline-strong" />
              <Status tone="neutral" label="INITIALIZING" pulse />
            </div>
            <WindowControls />
          </header>

          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6">
            <Loader2 aria-hidden="true" className="h-5 w-5 animate-spin text-accent" />
            <p className="font-mono text-xs text-ink-muted">
              Verifying encrypted vault registry...
            </p>
          </div>
        </div>
      );
    }

    if (status === "register" || vaults.length === 0) {
      return (
        <div className="flex h-screen w-screen flex-col overflow-hidden bg-canvas text-ink select-none">
          <header
            data-tauri-drag-region
            className="flex h-9 shrink-0 items-center justify-between border-b border-hairline bg-surface px-2.5"
          >
            <div data-tauri-drag-region className="flex items-center gap-2 pl-0.5">
              <BrandMark size={16} />
              <span className="text-xs font-semibold tracking-tight text-ink">Finnca</span>
              <span aria-hidden="true" className="h-3.5 w-px bg-hairline-strong" />
              <Status tone="accent" label="NEW VAULT" />
            </div>
            <WindowControls />
          </header>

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
    <TooltipProvider>
      {renderContent()}
      <VaultManagerModal initialView={managerView} onCloseReset={() => setManagerView("list")} />
      <ToastViewport />
    </TooltipProvider>
  );
}
