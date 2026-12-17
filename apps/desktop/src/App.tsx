import { QueryClientProvider } from "@tanstack/react-query";
import { useEffect } from "react";
import { AppShell } from "@/components/shell";
import { UnlockVault } from "@/features/auth/UnlockVault";
import { VaultGate } from "@/features/auth/VaultGate";
import { VaultManagerModal } from "@/features/auth/VaultManagerModal";
import { WorkspaceRouter } from "@/features/workspace/WorkspaceRouter";
import { useSessionBridge } from "@/hooks/useSessionBridge";
import { commands } from "@/lib/bindings";
import { queryClient } from "@/lib/queryClient";
import { useSessionStore } from "@/stores/sessionStore";

function FinncaApplication() {
  const status = useSessionStore((state) => state.status);

  // Mounted at the root (not inside the unlocked workspace) so session events
  // emitted during vault activation are received before the workspace mounts.
  useSessionBridge();

  useEffect(() => {
    let active = true;
    const bootRegistry = async () => {
      try {
        const result = await commands.listVaults();
        if (!active) {
          return;
        }
        if (result?.status === "ok") {
          useSessionStore.getState().setBootState(result.data);
        } else {
          useSessionStore.getState().setBootState([]);
        }
      } catch {
        if (!active) {
          return;
        }
        useSessionStore.getState().setBootState([]);
      }
    };

    void bootRegistry();
    return () => {
      active = false;
    };
  }, []);

  if (status !== "unlocked") {
    return <VaultGate />;
  }

  return (
    <>
      <AppShell lockedContent={<UnlockVault />}>
        <WorkspaceRouter />
      </AppShell>
      <VaultManagerModal />
    </>
  );
}

/**
 * Root Finnca desktop application wiring TanStack Query, Tauri boot registry
 * resolution, the security gate, and the utilitarian workbench shell.
 */
export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <FinncaApplication />
    </QueryClientProvider>
  );
}

export default App;
