import { create } from "zustand";
import type { LedgerEntryDetail_Serialize } from "@/lib/bindings";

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
  entryComposerOpen: boolean;
  entryComposerMode: EntryComposerMode | null;
  entryComposerEditing: LedgerEntryDetail_Serialize | null;
  entryComposerDuplicateSource: LedgerEntryDetail_Serialize | null;
  entryComposerNonce: number;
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
  openEntryComposer: (options?: OpenEntryComposerOptions) => void;
  closeEntryComposer: () => void;
  requestQuickEntry: () => void;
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
  entryComposerOpen: false,
  entryComposerMode: null,
  entryComposerEditing: null,
  entryComposerDuplicateSource: null,
  entryComposerNonce: 0,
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
      entryComposerOpen: false,
      entryComposerMode: null,
      entryComposerEditing: null,
      entryComposerDuplicateSource: null,
      pendingCreateAccount: false,
      ledgerAccountPrefixFilter: null,
      toasts: [],
    }),
}));
