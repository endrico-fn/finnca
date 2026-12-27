import { MutationCache, QueryCache, QueryClient } from "@tanstack/react-query";
import { FinncaIpcError } from "@/lib/api";
import type { LockReason } from "@/lib/bindings";
import { VAULT_LOCKED_MESSAGE } from "@/lib/format";
import { useSessionStore } from "@/stores/sessionStore";
import { useUiStore } from "@/stores/uiStore";

export function clearSessionOnLock(reason?: LockReason): void {
  void queryClient.cancelQueries();
  queryClient.clear();
  useSessionStore.getState().clearSensitiveState(reason);
  useUiStore.getState().resetTransientUi();
}

function handleVaultLockedQueryError(error: unknown): void {
  if (useSessionStore.getState().status !== "unlocked") {
    return;
  }
  if (
    (error instanceof FinncaIpcError && error.code === "VaultLocked") ||
    (error instanceof Error && error.message === VAULT_LOCKED_MESSAGE)
  ) {
    clearSessionOnLock("Timeout");
  }
}

export const queryClient = new QueryClient({
  queryCache: new QueryCache({
    onError: handleVaultLockedQueryError,
  }),
  mutationCache: new MutationCache({
    onError: handleVaultLockedQueryError,
  }),
  defaultOptions: {
    queries: {
      retry: false,
      refetchOnWindowFocus: false,
      staleTime: 30_000,
    },
    mutations: {
      retry: false,
    },
  },
});
