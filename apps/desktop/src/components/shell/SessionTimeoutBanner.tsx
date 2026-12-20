import { AlertTriangle, Lock } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { Button } from "@/components/ui";
import { performManualLock } from "@/hooks/useSessionBridge";
import { commands } from "@/lib/bindings";
import { formatCountdown } from "@/lib/format";
import { DURATION_FAST, EASE_IN_EXPO, EASE_OUT_EXPO } from "@/lib/motion";
import { clearSessionOnLock } from "@/lib/queryClient";
import { useSessionStore } from "@/stores/sessionStore";

export interface SessionTimeoutBannerProps {
  onLock?: () => void | Promise<void>;
}

export function SessionTimeoutBanner({ onLock }: SessionTimeoutBannerProps) {
  const status = useSessionStore((state) => state.status);
  const warningSeconds = useSessionStore((state) => state.warningSeconds);
  const setWarningSeconds = useSessionStore((state) => state.setWarningSeconds);

  const visible = status === "unlocked" && warningSeconds !== null;

  const handleStayUnlocked = async () => {
    setWarningSeconds(null);
    try {
      const result = await commands.heartbeatActivity();
      if (result?.status === "error" && result.error.code === "VaultLocked") {
        clearSessionOnLock("Timeout");
        return;
      }
      useSessionStore.getState().touchActivity();
    } catch {}
  };

  const handleLockNow = () => {
    if (onLock) {
      void onLock();
    } else {
      void performManualLock();
    }
  };

  return (
    <AnimatePresence initial={false}>
      {visible && warningSeconds !== null && (
        <motion.div
          key="session-timeout-banner"
          role="alert"
          initial={{ opacity: 0, height: 0 }}
          animate={{ opacity: 1, height: "auto" }}
          exit={{
            opacity: 0,
            height: 0,
            transition: { duration: DURATION_FAST, ease: EASE_IN_EXPO },
          }}
          transition={{ duration: DURATION_FAST, ease: EASE_OUT_EXPO }}
          className="overflow-hidden border-b border-warning-border bg-warning-subtle"
        >
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-1.5 text-xs text-warning">
            <div className="flex items-center gap-2">
              <AlertTriangle aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
              <span className="font-mono tabular-nums">
                Session locking in {formatCountdown(warningSeconds)} due to inactivity
              </span>
            </div>

            <div className="flex items-center gap-1.5">
              <Button variant="secondary" size="xs" onClick={() => void handleStayUnlocked()}>
                Stay Unlocked
              </Button>
              <Button
                variant="ghost"
                size="xs"
                leftIcon={<Lock aria-hidden="true" className="h-3 w-3" />}
                onClick={handleLockNow}
                className="text-warning hover:bg-warning/15 hover:text-warning"
              >
                Lock Now
              </Button>
            </div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
