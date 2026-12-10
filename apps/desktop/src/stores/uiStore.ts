import { create } from "zustand";

export type AppRoute =
  | "overview"
  | "ledger"
  | "accounts"
  | "reports"
  | "planning"
  | "currencies"
  | "settings";

export type ToastTone = "neutral" | "positive" | "warning" | "negative";

export type ToastItem = {
  id: string;
  tone: ToastTone;
  title: string;
  description?: string;
};

export type PushToastInput = Omit<ToastItem, "id"> & { id?: string };

export interface UiState {
  activeRoute: AppRoute;
  sidebarCollapsed: boolean;
  privacyMode: boolean;
  commandPaletteOpen: boolean;
  vaultManagerOpen: boolean;
  quickEntryFocusNonce: number;
  pendingQuickEntryFocus: boolean;
  createAccountRequestNonce: number;
  pendingCreateAccount: boolean;
  ledgerAccountPrefixFilter: string | null;
  toasts: ToastItem[];
  setActiveRoute: (route: AppRoute) => void;
  toggleSidebar: () => void;
  togglePrivacyMode: () => void;
  setPrivacyMode: (enabled: boolean) => void;
  setCommandPaletteOpen: (open: boolean) => void;
  setVaultManagerOpen: (open: boolean) => void;
  requestQuickEntry: () => void;
  clearQuickEntryFocus: () => void;
  requestCreateAccount: () => void;
  clearCreateAccountRequest: () => void;
  openLedgerForAccount: (accountPath: string) => void;
  clearLedgerAccountPrefixFilter: () => void;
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
  quickEntryFocusNonce: 0,
  pendingQuickEntryFocus: false,
  createAccountRequestNonce: 0,
  pendingCreateAccount: false,
  ledgerAccountPrefixFilter: null,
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

  setVaultManagerOpen: (open) => set({ vaultManagerOpen: open }),

  requestQuickEntry: () =>
    set((state) => ({
      activeRoute: "ledger",
      quickEntryFocusNonce: state.quickEntryFocusNonce + 1,
      pendingQuickEntryFocus: true,
      commandPaletteOpen: false,
    })),

  clearQuickEntryFocus: () => set({ pendingQuickEntryFocus: false }),

  requestCreateAccount: () =>
    set((state) => ({
      activeRoute: "accounts",
      createAccountRequestNonce: state.createAccountRequestNonce + 1,
      pendingCreateAccount: true,
      commandPaletteOpen: false,
    })),

  clearCreateAccountRequest: () => set({ pendingCreateAccount: false }),

  openLedgerForAccount: (accountPath) =>
    set({
      activeRoute: "ledger",
      ledgerAccountPrefixFilter: accountPath,
      commandPaletteOpen: false,
    }),

  clearLedgerAccountPrefixFilter: () => set({ ledgerAccountPrefixFilter: null }),

  pushToast: (toast) => {
    const id = toast.id ?? nextToastId();
    const item: ToastItem = {
      id,
      tone: toast.tone,
      title: toast.title,
      ...(toast.description !== undefined ? { description: toast.description } : {}),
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

  resetTransientUi: () =>
    set({
      commandPaletteOpen: false,
      vaultManagerOpen: false,
      pendingQuickEntryFocus: false,
      pendingCreateAccount: false,
      ledgerAccountPrefixFilter: null,
      toasts: [],
    }),
}));
