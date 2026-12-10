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
  toasts: ToastItem[];
  setActiveRoute: (route: AppRoute) => void;
  toggleSidebar: () => void;
  togglePrivacyMode: () => void;
  setPrivacyMode: (enabled: boolean) => void;
  setCommandPaletteOpen: (open: boolean) => void;
  setVaultManagerOpen: (open: boolean) => void;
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
      toasts: [],
    }),
}));
