import type { ReactNode } from "react";
import { ToastViewport, TooltipProvider } from "@/components/ui";
import { NewEntryModal } from "@/features/ledger/NewEntryModal";
import { useGlobalShortcuts } from "@/hooks/useGlobalShortcuts";
import { performManualLock } from "@/hooks/useSessionBridge";
import { useSessionStore } from "@/stores/sessionStore";
import { CommandPalette } from "./CommandPalette";
import { LockCurtain } from "./LockCurtain";
import { SessionTimeoutBanner } from "./SessionTimeoutBanner";
import { Sidebar } from "./Sidebar";
import { Statusline } from "./Statusline";
import { Topbar } from "./Topbar";

export interface AppShellProps {
  children?: ReactNode;
  lockedContent?: ReactNode;
  booksBalanced?: boolean;
  onLock?: () => void | Promise<void>;
}

/**
 * Primary utilitarian application workbench shell. Enforces strict security
 * isolation by unmounting all workspace children immediately whenever `status !== "unlocked"`.
 */
export function AppShell({ children, lockedContent, booksBalanced, onLock }: AppShellProps) {
  const status = useSessionStore((state) => state.status);
  const lockReason = useSessionStore((state) => state.lockReason);

  const handleLock = onLock ?? performManualLock;

  useGlobalShortcuts({ onLock: handleLock });

  if (status !== "unlocked") {
    return (
      <TooltipProvider>
        <LockCurtain lockReason={lockReason}>{lockedContent}</LockCurtain>
        <ToastViewport />
      </TooltipProvider>
    );
  }

  return (
    <TooltipProvider>
      <div className="flex h-screen w-screen flex-col overflow-hidden bg-canvas text-ink">
        <Topbar onLock={handleLock} />
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <Sidebar />
          <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
            <SessionTimeoutBanner onLock={handleLock} />
            <main className="flex min-h-0 flex-1 flex-col overflow-hidden bg-canvas">
              {children}
            </main>
          </div>
        </div>
        <Statusline booksBalanced={booksBalanced} />
        <CommandPalette onLock={handleLock} />
        <NewEntryModal />
        <ToastViewport />
      </div>
    </TooltipProvider>
  );
}
