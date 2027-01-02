import { create } from "zustand";
import type {
  LockReason,
  VaultSessionInfo,
  VaultSettings_Serialize,
  VaultSummary_Serialize,
} from "@/lib/bindings";
import { applyDensityPreference, applyMotionPreference } from "@/lib/preferences";
import { useUiStore } from "@/stores/uiStore";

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
  lastActivityAt: number | null;
  setBootState: (vaults: VaultSummary_Serialize[], options?: BootStateOptions) => void;
  setUnlocked: (session: VaultSessionInfo, vaults?: VaultSummary_Serialize[]) => void;
  updateSessionSettings: (settings: VaultSettings_Serialize) => void;
  setVaults: (vaults: VaultSummary_Serialize[]) => void;
  renameVaultInState: (vaultId: string, name: string) => void;
  setActiveVaultId: (vaultId: string | null) => void;
  setStatus: (status: SessionStatus) => void;
  setWarningSeconds: (seconds: number | null) => void;
  touchActivity: (timestamp?: number) => void;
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
  lastActivityAt: null,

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
      lastActivityAt: null,
    });
  },

  setUnlocked: (session, vaults) => {
    if (session.settings) {
      const uiState = useUiStore.getState();
      uiState.setPrivacyMode(session.settings.privacyModeDefault);
      uiState.setDateFormat(session.settings.dateFormat);
      uiState.setDensity(session.settings.density);
      uiState.setAnimationLevel(session.settings.animationLevel);
      applyDensityPreference(session.settings.density);
      applyMotionPreference(session.settings.animationLevel);
    }
    set((state) => ({
      status: "unlocked",
      session,
      vaults: vaults ?? state.vaults,
      activeVaultId: session.vaultId,
      warningSeconds: null,
      lockReason: null,
      lastActivityAt: Date.now(),
    }));
  },

  updateSessionSettings: (settings) =>
    set((state) => ({
      session: state.session
        ? {
            ...state.session,
            baseCurrency: settings.baseCurrency,
            timeoutSeconds: settings.timeoutSeconds,
            settings,
          }
        : state.session,
    })),

  setVaults: (vaults) =>
    set((state) => ({
      vaults,
      activeVaultId:
        state.activeVaultId && vaults.some((vault) => vault.id === state.activeVaultId)
          ? state.activeVaultId
          : resolveActiveVaultId(vaults),
    })),

  renameVaultInState: (vaultId, name) =>
    set((state) => ({
      vaults: state.vaults.map((vault) => (vault.id === vaultId ? { ...vault, name } : vault)),
      session:
        state.session && state.session.vaultId === vaultId
          ? { ...state.session, vaultName: name }
          : state.session,
    })),

  setActiveVaultId: (vaultId) => set({ activeVaultId: vaultId }),

  setStatus: (status) => set({ status }),

  setWarningSeconds: (seconds) => set({ warningSeconds: seconds }),

  touchActivity: (timestamp) =>
    set((state) =>
      state.status === "unlocked" ? { lastActivityAt: timestamp ?? Date.now() } : state,
    ),

  clearSensitiveState: (reason) =>
    set((state) => ({
      session: null,
      warningSeconds: null,
      lastActivityAt: null,
      status: state.status === "register" ? "register" : "locked",
      lockReason: state.status === "register" ? state.lockReason : (reason ?? null),
    })),
}));
