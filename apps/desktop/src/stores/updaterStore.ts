import { getVersion } from "@tauri-apps/api/app";
import type { Update } from "@tauri-apps/plugin-updater";
import { create } from "zustand";
import { commands } from "@/lib/bindings";
import { clearSessionOnLock } from "@/lib/queryClient";
import { useSessionStore } from "./sessionStore";
import { useUiStore } from "./uiStore";

export type UpdaterStatus =
  | "idle"
  | "checking"
  | "available"
  | "up-to-date"
  | "downloading"
  | "installing"
  | "error"
  | "unsupported";

export interface AvailableUpdateInfo {
  version: string;
  date?: string;
  body?: string;
}

const AUTO_CHECK_STORAGE_KEY = "finnca:auto-check-updates";
const FALLBACK_APP_VERSION = "0.2.0";

let pendingUpdateHandle: Update | null = null;

function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

function readPersistedAutoCheck(): boolean {
  try {
    if (typeof window === "undefined" || !window.localStorage) {
      return true;
    }
    const raw = window.localStorage.getItem(AUTO_CHECK_STORAGE_KEY);
    if (raw === null) {
      return true;
    }
    return raw === "true";
  } catch {
    return true;
  }
}

function persistAutoCheck(enabled: boolean): void {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.setItem(AUTO_CHECK_STORAGE_KEY, String(enabled));
    }
  } catch {
    // Ignore storage errors (private mode / restricted sandbox).
  }
}

async function releasePendingHandle(): Promise<void> {
  if (!pendingUpdateHandle) {
    return;
  }
  const previous = pendingUpdateHandle;
  pendingUpdateHandle = null;
  try {
    await previous.close();
  } catch {
    // Best-effort cleanup of native updater handle.
  }
}

export function clearPendingUpdateHandleForTests(): void {
  pendingUpdateHandle = null;
}

export interface UpdaterState {
  currentVersion: string;
  status: UpdaterStatus;
  availableUpdate: AvailableUpdateInfo | null;
  downloadedBytes: number;
  totalBytes: number | null;
  error: string | null;
  lastCheckedAt: number | null;
  autoCheckEnabled: boolean;
  dialogOpen: boolean;
  setDialogOpen: (open: boolean) => void;
  setAutoCheckEnabled: (enabled: boolean) => void;
  initAppVersion: () => Promise<void>;
  checkForUpdates: (options?: { silent?: boolean }) => Promise<void>;
  downloadAndInstallUpdate: () => Promise<void>;
}

export const useUpdaterStore = create<UpdaterState>((set, get) => ({
  currentVersion: FALLBACK_APP_VERSION,
  status: "idle",
  availableUpdate: null,
  downloadedBytes: 0,
  totalBytes: null,
  error: null,
  lastCheckedAt: null,
  autoCheckEnabled: readPersistedAutoCheck(),
  dialogOpen: false,

  setDialogOpen: (dialogOpen) => set({ dialogOpen }),

  setAutoCheckEnabled: (autoCheckEnabled) => {
    persistAutoCheck(autoCheckEnabled);
    set({ autoCheckEnabled });
  },

  initAppVersion: async () => {
    if (!isTauriRuntime()) {
      return;
    }
    try {
      const version = await getVersion();
      if (typeof version === "string" && version.trim().length > 0) {
        set({ currentVersion: version.trim() });
      }
    } catch {
      // Fall back to bundled constant outside Tauri runtime.
    }
  },

  checkForUpdates: async (options) => {
    const silent = options?.silent ?? false;
    const currentStatus = get().status;
    if (
      currentStatus === "checking" ||
      currentStatus === "downloading" ||
      currentStatus === "installing"
    ) {
      return;
    }

    if (!isTauriRuntime()) {
      if (!silent) {
        set({
          status: "unsupported",
          error: null,
          lastCheckedAt: Date.now(),
        });
        useUiStore.getState().pushToast({
          tone: "neutral",
          title: "Updater unavailable",
          description: "In-app updates are only available in the installed Finnca desktop app.",
        });
      }
      return;
    }

    set({ status: "checking", error: null });
    try {
      const { check } = await import("@tauri-apps/plugin-updater");
      const update = await check();
      const checkedAt = Date.now();

      if (update) {
        await releasePendingHandle();
        pendingUpdateHandle = update;
        const nextInfo: AvailableUpdateInfo = {
          version: update.version,
          ...(update.date ? { date: update.date } : {}),
          ...(update.body ? { body: update.body } : {}),
        };
        set({
          status: "available",
          availableUpdate: nextInfo,
          downloadedBytes: 0,
          totalBytes: null,
          error: null,
          lastCheckedAt: checkedAt,
          ...(silent ? {} : { dialogOpen: true }),
        });
        if (silent) {
          useUiStore.getState().pushToast({
            id: "finnca-update-available",
            tone: "neutral",
            title: `Finnca v${update.version} is available`,
            description: "Open Settings or click the version badge to review and install.",
          });
        }
        return;
      }

      await releasePendingHandle();
      set({
        status: "up-to-date",
        availableUpdate: null,
        downloadedBytes: 0,
        totalBytes: null,
        error: null,
        lastCheckedAt: checkedAt,
      });
      if (!silent) {
        useUiStore.getState().pushToast({
          tone: "positive",
          title: "Finnca is up to date",
          description: `Running latest signed version v${get().currentVersion}.`,
        });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to check for updates.";
      set({
        status: "error",
        error: message,
        lastCheckedAt: Date.now(),
      });
      if (!silent) {
        useUiStore.getState().pushToast({
          tone: "negative",
          title: "Update check failed",
          description: message,
        });
      }
    }
  },

  downloadAndInstallUpdate: async () => {
    const update = pendingUpdateHandle;
    const status = get().status;
    if (!update || status === "downloading" || status === "installing") {
      return;
    }

    set({
      status: "downloading",
      downloadedBytes: 0,
      totalBytes: null,
      error: null,
    });

    try {
      await update.downloadAndInstall((event) => {
        switch (event.event) {
          case "Started": {
            set({
              status: "downloading",
              downloadedBytes: 0,
              totalBytes: event.data.contentLength ?? null,
            });
            break;
          }
          case "Progress": {
            set((state) => ({
              downloadedBytes: state.downloadedBytes + event.data.chunkLength,
            }));
            break;
          }
          case "Finished": {
            set({ status: "installing" });
            break;
          }
        }
      });

      set({ status: "installing" });
      await releasePendingHandle();

      // Lock and checkpoint any active vault cleanly before relaunching the binary.
      if (useSessionStore.getState().status === "unlocked") {
        try {
          await commands.lockVault();
        } catch {
          // Proceed with relaunch even if backend lock returned already-locked.
        }
        clearSessionOnLock("Manual");
      }

      const { relaunch } = await import("@tauri-apps/plugin-process");
      await relaunch();
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to install update.";
      set({
        status: "error",
        error: message,
      });
    }
  },
}));
