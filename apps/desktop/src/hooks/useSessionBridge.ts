import { useEffect, useRef } from "react";
import {
  ACCOUNTS_QUERY_KEY,
  accountDetailQueryKey,
  accountRegisterQueryKey,
  RECONCILIATION_QUERY_KEY,
} from "@/features/accounts/queryKeys";
import { LEDGER_QUERY_KEY } from "@/features/ledger/queryKeys";
import { PLANNING_QUERY_KEY } from "@/features/planning/queryKeys";
import { commands, events, type LedgerMutated } from "@/lib/bindings";
import { clearSessionOnLock, queryClient } from "@/lib/queryClient";
import {
  AUDIT_LOGS_QUERY_KEY,
  CURRENCIES_QUERY_KEY,
  FX_QUERY_KEY,
  PAYEES_QUERY_KEY,
  REPORTS_QUERY_KEY,
  RULES_QUERY_KEY,
  TAGS_QUERY_KEY,
  VAULT_SETTINGS_QUERY_KEY,
  VAULT_TELEMETRY_QUERY_KEY,
} from "@/lib/queryKeys";
import { useSessionStore } from "@/stores/sessionStore";
import { useUiStore } from "@/stores/uiStore";

const ACTIVITY_HEARTBEAT_THROTTLE_MS = 5_000;
const RESUME_VERIFY_THROTTLE_MS = 1_000;

function invalidateForLedgerMutation(payload: LedgerMutated): void {
  const kind = payload.mutationKind;
  const vaultId = useSessionStore.getState().session?.vaultId ?? null;

  void queryClient.invalidateQueries({ queryKey: VAULT_TELEMETRY_QUERY_KEY });
  void queryClient.invalidateQueries({ queryKey: AUDIT_LOGS_QUERY_KEY });

  if (kind.startsWith("rule_")) {
    void queryClient.invalidateQueries({ queryKey: RULES_QUERY_KEY });
    return;
  }

  if (kind.startsWith("tag")) {
    void queryClient.invalidateQueries({ queryKey: TAGS_QUERY_KEY });
    void queryClient.invalidateQueries({ queryKey: LEDGER_QUERY_KEY });
    void queryClient.invalidateQueries({ queryKey: RULES_QUERY_KEY });
    void queryClient.invalidateQueries({ queryKey: REPORTS_QUERY_KEY });
    return;
  }

  if (
    kind.startsWith("budget_") ||
    (kind.startsWith("scheduled_") && kind !== "scheduled_posted")
  ) {
    void queryClient.invalidateQueries({ queryKey: PLANNING_QUERY_KEY });
    void queryClient.invalidateQueries({ queryKey: REPORTS_QUERY_KEY });
    return;
  }

  if (kind === "settings_updated") {
    void queryClient.invalidateQueries({ queryKey: VAULT_SETTINGS_QUERY_KEY });
    void queryClient.invalidateQueries({ queryKey: ACCOUNTS_QUERY_KEY });
    void queryClient.invalidateQueries({ queryKey: PLANNING_QUERY_KEY });
    void queryClient.invalidateQueries({ queryKey: REPORTS_QUERY_KEY });
    void queryClient.invalidateQueries({ queryKey: FX_QUERY_KEY });
    void queryClient.invalidateQueries({ queryKey: CURRENCIES_QUERY_KEY });
    return;
  }

  if (kind.startsWith("currency_") || kind.startsWith("fx_rate_")) {
    void queryClient.invalidateQueries({ queryKey: CURRENCIES_QUERY_KEY });
    void queryClient.invalidateQueries({ queryKey: FX_QUERY_KEY });
    void queryClient.invalidateQueries({ queryKey: ACCOUNTS_QUERY_KEY });
    void queryClient.invalidateQueries({ queryKey: PLANNING_QUERY_KEY });
    void queryClient.invalidateQueries({ queryKey: REPORTS_QUERY_KEY });
    return;
  }

  void queryClient.invalidateQueries({ queryKey: LEDGER_QUERY_KEY });
  void queryClient.invalidateQueries({ queryKey: ACCOUNTS_QUERY_KEY });
  void queryClient.invalidateQueries({ queryKey: RECONCILIATION_QUERY_KEY });
  void queryClient.invalidateQueries({ queryKey: PLANNING_QUERY_KEY });
  void queryClient.invalidateQueries({ queryKey: TAGS_QUERY_KEY });
  void queryClient.invalidateQueries({ queryKey: PAYEES_QUERY_KEY });
  void queryClient.invalidateQueries({ queryKey: REPORTS_QUERY_KEY });
  void queryClient.invalidateQueries({ queryKey: FX_QUERY_KEY });

  if (payload.affectedAccounts.length > 0 && vaultId) {
    for (const accountId of payload.affectedAccounts) {
      void queryClient.invalidateQueries({ queryKey: accountDetailQueryKey(vaultId, accountId) });
      void queryClient.invalidateQueries({
        queryKey: accountRegisterQueryKey(vaultId, accountId, undefined),
      });
    }
  }
}

function pushScheduledDueToast(count: number): void {
  useUiStore.getState().pushToast({
    id: "scheduled-due-notice",
    tone: "warning",
    title: `${count} scheduled transaction(s) due`,
    description: "Open Planning to post or skip due recurring entries.",
  });
}

export async function performManualLock(): Promise<void> {
  try {
    await commands.lockVault();
  } catch {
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
  } catch {}
}

export function useSessionBridge(): void {
  const status = useSessionStore((state) => state.status);
  const lastHeartbeatAtRef = useRef<number | null>(null);
  const pendingDueNoticeRef = useRef<number | null>(null);

  useEffect(() => {
    let disposed = false;
    const unlisteners: Array<() => void> = [];

    const subscribeAll = async () => {
      await Promise.all([
        safeListen(
          events.vaultLocked.listen,
          (payload) => {
            pendingDueNoticeRef.current = null;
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
          (payload) => {
            invalidateForLedgerMutation(payload);
          },
          () => disposed,
          unlisteners,
        ),
        safeListen(
          events.scheduledDueNotice.listen,
          (payload) => {
            if (payload.count <= 0) {
              return;
            }
            if (useSessionStore.getState().status === "unlocked") {
              pushScheduledDueToast(payload.count);
            } else {
              pendingDueNoticeRef.current = payload.count;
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
      return;
    }
    const pending = pendingDueNoticeRef.current;
    if (pending !== null) {
      pendingDueNoticeRef.current = null;
      pushScheduledDueToast(pending);
    }
  }, [status]);

  useEffect(() => {
    if (status !== "unlocked") {
      lastHeartbeatAtRef.current = null;
      return;
    }

    const sendHeartbeat = (throttleMs: number) => {
      const now = Date.now();
      const lastHeartbeatAt = lastHeartbeatAtRef.current;
      if (lastHeartbeatAt !== null && now - lastHeartbeatAt < throttleMs) {
        return;
      }
      lastHeartbeatAtRef.current = now;

      const sessionState = useSessionStore.getState();
      if (sessionState.warningSeconds !== null) {
        sessionState.setWarningSeconds(null);
      }
      sessionState.touchActivity(now);

      void commands
        .heartbeatActivity()
        .then((result) => {
          if (
            result?.status === "error" &&
            result.error.code === "VaultLocked" &&
            useSessionStore.getState().status === "unlocked"
          ) {
            clearSessionOnLock("Timeout");
          }
        })
        .catch(() => {});
    };

    const recordActivity = () => {
      // Do not dismiss the pre-lock warning banner on passive pointer movement/scroll
      // so the user can move the cursor toward "Lock Now" without collapsing the banner.
      if (useSessionStore.getState().warningSeconds !== null) {
        return;
      }
      sendHeartbeat(ACTIVITY_HEARTBEAT_THROTTLE_MS);
    };
    const recordDirectInteraction = (event: Event) => {
      if (useSessionStore.getState().warningSeconds !== null) {
        if (
          event.target instanceof Element &&
          event.target.closest("[data-session-timeout-banner='true']")
        ) {
          return;
        }
      }
      sendHeartbeat(ACTIVITY_HEARTBEAT_THROTTLE_MS);
    };
    const verifyOnResume = () => {
      if (document.visibilityState === "hidden") {
        return;
      }
      if (useSessionStore.getState().warningSeconds !== null) {
        return;
      }
      sendHeartbeat(RESUME_VERIFY_THROTTLE_MS);
    };

    window.addEventListener("pointerdown", recordDirectInteraction, { passive: true });
    window.addEventListener("pointermove", recordActivity, { passive: true });
    window.addEventListener("keydown", recordDirectInteraction, { passive: true });
    window.addEventListener("wheel", recordActivity, { passive: true });
    window.addEventListener("scroll", recordActivity, { passive: true, capture: true });
    window.addEventListener("focus", verifyOnResume, { passive: true });
    document.addEventListener("visibilitychange", verifyOnResume);

    return () => {
      lastHeartbeatAtRef.current = null;
      window.removeEventListener("pointerdown", recordDirectInteraction);
      window.removeEventListener("pointermove", recordActivity);
      window.removeEventListener("keydown", recordDirectInteraction);
      window.removeEventListener("wheel", recordActivity);
      window.removeEventListener("scroll", recordActivity, { capture: true });
      window.removeEventListener("focus", verifyOnResume);
      document.removeEventListener("visibilitychange", verifyOnResume);
    };
  }, [status]);
}
