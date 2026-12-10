import { create } from "zustand";
import type { LockReason, VaultSessionInfo, VaultSummary_Serialize } from "@/lib/bindings";

export type SessionStatus = "booting" | "register" | "locked" | "unlocked";

export interface BootStateOptions {
  activeVaultId?: string | null;
  status?: Exclude<SessionStatus, "unlocked">;
  lockReason?: LockReason | null;
}

export interface SessionState {
  status: SessionStatus;
  session: VaultSessionInfo | null;
  vaults: VaultSummary_Serialize[];
  activeVaultId: string | null;
  warningSeconds: number | null;
  lockReason: LockReason | null;
  setBootState: (vaults: VaultSummary_Serialize[], options?: BootStateOptions) => void;
  setUnlocked: (session: VaultSessionInfo, vaults?: VaultSummary_Serialize[]) => void;
  setVaults: (vaults: VaultSummary_Serialize[]) => void;
  setActiveVaultId: (vaultId: string | null) => void;
  setStatus: (status: SessionStatus) => void;
  setWarningSeconds: (seconds: number | null) => void;
  clearSensitiveState: (reason?: LockReason) => void;
}

function resolveActiveVaultId(vaults: VaultSummary_Serialize[]): string | null {
  return vaults.find((vault) => vault.isActive)?.id ?? vaults[0]?.id ?? null;
}

export const useSessionStore = create<SessionState>((set) => ({
  status: "booting",
  session: null,
  vaults: [],
  activeVaultId: null,
  warningSeconds: null,
  lockReason: null,

  setBootState: (vaults, options) => {
    const resolvedActiveId =
      options?.activeVaultId !== undefined ? options.activeVaultId : resolveActiveVaultId(vaults);
    const resolvedStatus = options?.status ?? (vaults.length === 0 ? "register" : "locked");

    set({
      status: resolvedStatus,
      session: null,
      vaults,
      activeVaultId: resolvedActiveId,
      warningSeconds: null,
      lockReason: options?.lockReason ?? null,
    });
  },

  setUnlocked: (session, vaults) =>
    set((state) => ({
      status: "unlocked",
      session,
      vaults: vaults ?? state.vaults,
      activeVaultId: session.vaultId,
      warningSeconds: null,
      lockReason: null,
    })),

  setVaults: (vaults) =>
    set((state) => ({
      vaults,
      activeVaultId:
        state.activeVaultId && vaults.some((vault) => vault.id === state.activeVaultId)
          ? state.activeVaultId
          : resolveActiveVaultId(vaults),
    })),

  setActiveVaultId: (vaultId) => set({ activeVaultId: vaultId }),

  setStatus: (status) => set({ status }),

  setWarningSeconds: (seconds) => set({ warningSeconds: seconds }),

  clearSensitiveState: (reason) =>
    set((state) => ({
      session: null,
      warningSeconds: null,
      status: state.status === "register" ? "register" : "locked",
      lockReason: state.status === "register" ? state.lockReason : (reason ?? null),
    })),
}));
