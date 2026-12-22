import { QueryClientProvider } from "@tanstack/react-query";
import { MotionConfig } from "motion/react";
import { useEffect } from "react";
import { AppShell, ErrorBoundary } from "@/components/shell";
import { ToastViewport, TooltipProvider } from "@/components/ui";
import { UnlockVault } from "@/features/auth/UnlockVault";
import { VaultGate } from "@/features/auth/VaultGate";
import { VaultManagerModal } from "@/features/auth/VaultManagerModal";
import { WorkspaceRouter } from "@/features/workspace/WorkspaceRouter";
import { useSessionBridge } from "@/hooks/useSessionBridge";
import { commands } from "@/lib/bindings";
import { queryClient } from "@/lib/queryClient";
import { useSessionStore } from "@/stores/sessionStore";
import { useUiStore } from "@/stores/uiStore";

function FinncaApplication() {
  const status = useSessionStore((state) => state.status);
  const animationLevel = useUiStore((state) => state.animationLevel);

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

  return (
    <MotionConfig reducedMotion={animationLevel === "Reduced" ? "always" : "user"}>
      <TooltipProvider>
        <ErrorBoundary>
          {status !== "unlocked" ? (
            <VaultGate hideToastViewport hideVaultManager />
          ) : (
            <AppShell hideToastViewport lockedContent={<UnlockVault />}>
              <WorkspaceRouter />
            </AppShell>
          )}
        </ErrorBoundary>
        <VaultManagerModal />
        <ToastViewport />
      </TooltipProvider>
    </MotionConfig>
  );
}

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <FinncaApplication />
    </QueryClientProvider>
  );
}

export default App;
