import { useEffect, useRef } from "react";
import { commands, events, type LockReason } from "@/lib/bindings";
import { queryClient } from "@/lib/queryClient";
import { useSessionStore } from "@/stores/sessionStore";
import { useUiStore } from "@/stores/uiStore";

const ACTIVITY_HEARTBEAT_THROTTLE_MS = 5_000;

/**
 * Immediately wipes cached financial queries, clears active session state, and
 * resets transient UI overlays so zero sensitive data remains behind `LockCurtain`.
 */
export function clearSessionOnLock(reason?: LockReason): void {
  queryClient.clear();
  useSessionStore.getState().clearSensitiveState(reason);
  useUiStore.getState().resetTransientUi();
}

/**
 * Invokes the backend `lockVault` command and fails closed by locking client
 * state immediately even when running outside a Tauri IPC host.
 */
export async function performManualLock(): Promise<void> {
  try {
    await commands.lockVault();
  } catch {
    // Running outside Tauri host or IPC unavailable; still lock client state immediately.
  } finally {
    clearSessionOnLock("Manual");
  }
}

async function safeListen<T>(
  subscribe: (callback: (event: { payload: T }) => void) => Promise<() => void>,
  onPayload: (payload: T) => void,
  isDisposed: () => boolean,
  unlisteners: Array<() => void>,
): Promise<void> {
  try {
    const unlisten = await subscribe((event) => {
      if (isDisposed()) {
        return;
      }
      onPayload(event.payload);
    });
    if (isDisposed()) {
      unlisten();
      return;
    }
    unlisteners.push(unlisten);
  } catch {
    // Non-Tauri browser or test environment without mocked event bridge.
  }
}

/**
 * Bridges Tauri session events (`vaultLocked`, `sessionTimeoutWarning`,
 * `ledgerMutated`) into client stores and sends throttled activity heartbeats
 * while a vault session is unlocked.
 */
export function useSessionBridge(): void {
  const status = useSessionStore((state) => state.status);
  const lastHeartbeatAtRef = useRef<number | null>(null);

  useEffect(() => {
    let disposed = false;
    const unlisteners: Array<() => void> = [];

    const subscribeAll = async () => {
      await Promise.all([
        safeListen(
          events.vaultLocked.listen,
          (payload) => {
            clearSessionOnLock(payload.reason);
          },
          () => disposed,
          unlisteners,
        ),
        safeListen(
          events.sessionTimeoutWarning.listen,
          (payload) => {
            useSessionStore.getState().setWarningSeconds(payload.secondsRemaining);
          },
          () => disposed,
          unlisteners,
        ),
        safeListen(
          events.ledgerMutated.listen,
          () => {
            void queryClient.invalidateQueries();
          },
          () => disposed,
          unlisteners,
        ),
        safeListen(
          events.scheduledDueNotice.listen,
          (payload) => {
            if (payload.count > 0 && useSessionStore.getState().status === "unlocked") {
              useUiStore.getState().pushToast({
                id: "scheduled-due-notice",
                tone: "warning",
                title: `${payload.count} scheduled transaction(s) due`,
                description: "Open Planning to post or skip due recurring entries.",
              });
            }
          },
          () => disposed,
          unlisteners,
        ),
      ]);
    };

    void subscribeAll();

    return () => {
      disposed = true;
      for (const unlisten of unlisteners) {
        unlisten();
      }
    };
  }, []);

  useEffect(() => {
    if (status !== "unlocked") {
      lastHeartbeatAtRef.current = null;
      return;
    }

    const recordActivity = () => {
      const now = Date.now();
      const lastHeartbeatAt = lastHeartbeatAtRef.current;
      if (lastHeartbeatAt !== null && now - lastHeartbeatAt < ACTIVITY_HEARTBEAT_THROTTLE_MS) {
        return;
      }
      lastHeartbeatAtRef.current = now;

      const sessionState = useSessionStore.getState();
      if (sessionState.warningSeconds !== null) {
        sessionState.setWarningSeconds(null);
      }

      void commands.heartbeatActivity().catch(() => {
        // Ignore IPC errors outside Tauri runtime.
      });
    };

    window.addEventListener("pointerdown", recordActivity, { passive: true });
    window.addEventListener("keydown", recordActivity, { passive: true });
    window.addEventListener("focus", recordActivity, { passive: true });

    return () => {
      lastHeartbeatAtRef.current = null;
      window.removeEventListener("pointerdown", recordActivity);
      window.removeEventListener("keydown", recordActivity);
      window.removeEventListener("focus", recordActivity);
    };
  }, [status]);
}
