import { create } from "zustand";
import type { AnimationLevel, LedgerEntryDetail_Serialize, UiDensity } from "@/lib/bindings";

export type AppRoute =
  | "overview"
  | "ledger"
  | "accounts"
  | "reports"
  | "planning"
  | "currencies"
  | "settings";

export type ToastTone = "neutral" | "positive" | "warning" | "negative";

export type VaultManagerModalView = "list" | "import";

export type ToastItem = {
  id: string;
  tone: ToastTone;
  title: string;
  description?: string;
  updatedAt: number;
};

export type PushToastInput = Omit<ToastItem, "id" | "updatedAt"> & {
  id?: string;
  updatedAt?: number;
};

export interface DrilldownDateRange {
  dateFrom: string;
  dateTo: string;
}

export type EntryComposerMode = "quick" | "split";

export interface OpenEntryComposerOptions {
  mode?: EntryComposerMode;
  editingEntry?: LedgerEntryDetail_Serialize | null;
  duplicateFrom?: LedgerEntryDetail_Serialize | null;
}

export interface UiState {
  activeRoute: AppRoute;
  sidebarCollapsed: boolean;
  privacyMode: boolean;
  commandPaletteOpen: boolean;
  vaultManagerOpen: boolean;
  vaultManagerView: VaultManagerModalView;
  animationLevel: AnimationLevel;
  density: UiDensity;
  entryComposerOpen: boolean;
  entryComposerMode: EntryComposerMode | null;
  entryComposerEditing: LedgerEntryDetail_Serialize | null;
  entryComposerDuplicateSource: LedgerEntryDetail_Serialize | null;
  entryComposerNonce: number;
  createAccountRequestNonce: number;
  pendingCreateAccount: boolean;
  activeAccountRegisterId: string | null;
  ledgerAccountPrefixFilter: string | null;
  drilldownDateRange: DrilldownDateRange | null;
  dateFormat: string;
  toasts: ToastItem[];
  setActiveRoute: (route: AppRoute) => void;
  toggleSidebar: () => void;
  togglePrivacyMode: () => void;
  setPrivacyMode: (enabled: boolean) => void;
  setCommandPaletteOpen: (open: boolean) => void;
  setVaultManagerOpen: (open: boolean, view?: VaultManagerModalView) => void;
  setAnimationLevel: (level: AnimationLevel) => void;
  setDensity: (density: UiDensity) => void;
  openEntryComposer: (options?: OpenEntryComposerOptions) => void;
  closeEntryComposer: () => void;
  requestQuickEntry: () => void;
  requestCreateAccount: () => void;
  clearCreateAccountRequest: () => void;
  openAccountRegister: (accountId: string, dateRange?: DrilldownDateRange | null) => void;
  closeAccountRegister: () => void;
  openLedgerForAccount: (accountPath: string, dateRange?: DrilldownDateRange | null) => void;
  clearLedgerAccountPrefixFilter: () => void;
  consumeDrilldownDateRange: () => void;
  setDateFormat: (dateFormat: string) => void;
  pushToast: (toast: PushToastInput) => string;
  dismissToast: (id: string) => void;
  resetTransientUi: () => void;
}

const MAX_VISIBLE_TOASTS = 5;
let toastSequence = 0;

function nextToastId(): string {
  toastSequence += 1;
  return `toast-${Date.now()}-${toastSequence}`;
}

export const useUiStore = create<UiState>((set) => ({
  activeRoute: "overview",
  sidebarCollapsed: false,
  privacyMode: false,
  commandPaletteOpen: false,
  vaultManagerOpen: false,
  vaultManagerView: "list",
  animationLevel: "Full",
  density: "Compact",
  entryComposerOpen: false,
  entryComposerMode: null,
  entryComposerEditing: null,
  entryComposerDuplicateSource: null,
  entryComposerNonce: 0,
  createAccountRequestNonce: 0,
  pendingCreateAccount: false,
  activeAccountRegisterId: null,
  ledgerAccountPrefixFilter: null,
  drilldownDateRange: null,
  dateFormat: "YYYY-MM-DD",
  toasts: [],

  setActiveRoute: (route) => set({ activeRoute: route }),

  toggleSidebar: () =>
    set((state) => ({
      sidebarCollapsed: !state.sidebarCollapsed,
    })),

  togglePrivacyMode: () =>
    set((state) => ({
      privacyMode: !state.privacyMode,
    })),

  setPrivacyMode: (enabled) => set({ privacyMode: enabled }),

  setCommandPaletteOpen: (open) => set({ commandPaletteOpen: open }),

  setVaultManagerOpen: (open, view) =>
    set((state) => ({
      vaultManagerOpen: open,
      vaultManagerView: open ? (view ?? state.vaultManagerView) : "list",
    })),

  setAnimationLevel: (animationLevel) => set({ animationLevel }),

  setDensity: (density) => set({ density }),

  openEntryComposer: (options) =>
    set((state) => ({
      entryComposerOpen: true,
      entryComposerMode: options?.mode ?? null,
      entryComposerEditing: options?.editingEntry ?? null,
      entryComposerDuplicateSource: options?.duplicateFrom ?? null,
      entryComposerNonce: state.entryComposerNonce + 1,
      commandPaletteOpen: false,
    })),

  closeEntryComposer: () =>
    set({
      entryComposerOpen: false,
      entryComposerMode: null,
      entryComposerEditing: null,
      entryComposerDuplicateSource: null,
    }),

  requestQuickEntry: () =>
    set((state) => ({
      entryComposerOpen: true,
      entryComposerMode: null,
      entryComposerEditing: null,
      entryComposerDuplicateSource: null,
      entryComposerNonce: state.entryComposerNonce + 1,
      commandPaletteOpen: false,
    })),

  requestCreateAccount: () =>
    set((state) => ({
      activeRoute: "accounts",
      activeAccountRegisterId: null,
      createAccountRequestNonce: state.createAccountRequestNonce + 1,
      pendingCreateAccount: true,
      commandPaletteOpen: false,
    })),

  clearCreateAccountRequest: () => set({ pendingCreateAccount: false }),

  openAccountRegister: (accountId, dateRange = null) =>
    set({
      activeRoute: "accounts",
      activeAccountRegisterId: accountId,
      drilldownDateRange: dateRange,
      commandPaletteOpen: false,
    }),

  closeAccountRegister: () => set({ activeAccountRegisterId: null }),

  openLedgerForAccount: (accountPath, dateRange = null) =>
    set({
      activeRoute: "ledger",
      ledgerAccountPrefixFilter: accountPath,
      drilldownDateRange: dateRange,
      commandPaletteOpen: false,
    }),

  clearLedgerAccountPrefixFilter: () => set({ ledgerAccountPrefixFilter: null }),

  consumeDrilldownDateRange: () => set({ drilldownDateRange: null }),

  setDateFormat: (dateFormat) => set({ dateFormat }),

  pushToast: (toast) => {
    const id = toast.id ?? nextToastId();
    const item: ToastItem = {
      id,
      tone: toast.tone,
      title: toast.title,
      ...(toast.description !== undefined ? { description: toast.description } : {}),
      updatedAt: Date.now(),
    };
    set((state) => {
      const deduplicated = state.toasts.filter((existing) => existing.id !== id);
      const nextToasts = [...deduplicated, item].slice(-MAX_VISIBLE_TOASTS);
      return { toasts: nextToasts };
    });
    return id;
  },

  dismissToast: (id) =>
    set((state) => ({
      toasts: state.toasts.filter((toast) => toast.id !== id),
    })),

  // Resets only ephemeral UI state. User preferences (animationLevel, density,
  // dateFormat) are owned by vault settings and must survive a lock/unlock cycle.
  resetTransientUi: () =>
    set({
      commandPaletteOpen: false,
      vaultManagerOpen: false,
      vaultManagerView: "list",
      entryComposerOpen: false,
      entryComposerMode: null,
      entryComposerEditing: null,
      entryComposerDuplicateSource: null,
      pendingCreateAccount: false,
      activeAccountRegisterId: null,
      ledgerAccountPrefixFilter: null,
      drilldownDateRange: null,
      toasts: [],
    }),
}));
