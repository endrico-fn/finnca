import { useEffect, useRef } from "react";
import { performManualLock } from "@/hooks/useSessionBridge";
import { isEditableKeyboardTarget } from "@/lib/dom";
import { useSessionStore } from "@/stores/sessionStore";
import { type AppRoute, useUiStore } from "@/stores/uiStore";

const CHORD_TIMEOUT_MS = 700;

const ROUTE_CHORD_MAP: Record<string, AppRoute> = {
  o: "overview",
  l: "ledger",
  a: "accounts",
  r: "reports",
  p: "planning",
  c: "currencies",
  s: "settings",
};

export interface UseGlobalShortcutsOptions {
  onLock?: () => void | Promise<void>;
}

export function useGlobalShortcuts(options?: UseGlobalShortcutsOptions): void {
  const status = useSessionStore((state) => state.status);
  const onLockRef = useRef(options?.onLock);
  useEffect(() => {
    onLockRef.current = options?.onLock;
  }, [options?.onLock]);

  useEffect(() => {
    if (status !== "unlocked") {
      return;
    }

    let chordArmed = false;
    let chordTimer: number | null = null;

    const disarmChord = () => {
      chordArmed = false;
      if (chordTimer !== null) {
        window.clearTimeout(chordTimer);
        chordTimer = null;
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.repeat) {
        return;
      }
      if (useSessionStore.getState().status !== "unlocked") {
        disarmChord();
        return;
      }

      const key = event.key.toLowerCase();
      const hasPrimaryMod = event.ctrlKey || event.metaKey;
      const isEditable =
        isEditableKeyboardTarget(event.target) || isEditableKeyboardTarget(document.activeElement);
      const uiState = useUiStore.getState();

      if (hasPrimaryMod && !event.altKey) {
        // Locking is a deliberate security action and stays global even while
        // typing. Every other shortcut yields to editable fields so native
        // text editing (Ctrl+K / Ctrl+B / Ctrl+Shift+P) keeps working.
        if (!event.shiftKey && key === "l") {
          event.preventDefault();
          disarmChord();
          if (onLockRef.current) {
            void onLockRef.current();
          } else {
            void performManualLock();
          }
          return;
        }

        if (!event.shiftKey && key === "k") {
          // Ctrl+K stays available while the palette itself is open so it can
          // toggle closed, even when focus sits in the palette search field.
          if (isEditable && !uiState.commandPaletteOpen) {
            disarmChord();
            return;
          }
          const hasOpenDialog =
            document.querySelector('[role="dialog"], [role="alertdialog"]') !== null;
          if (hasOpenDialog && !uiState.commandPaletteOpen) {
            return;
          }
          event.preventDefault();
          disarmChord();
          useUiStore.getState().setCommandPaletteOpen(!uiState.commandPaletteOpen);
          return;
        }

        if (isEditable) {
          disarmChord();
          return;
        }

        const hasOpenDialog =
          document.querySelector('[role="dialog"], [role="alertdialog"]') !== null;
        if (hasOpenDialog) {
          disarmChord();
          return;
        }

        if (event.shiftKey && key === "p") {
          event.preventDefault();
          disarmChord();
          useUiStore.getState().togglePrivacyMode();
          return;
        }
        if (!event.shiftKey && key === "b") {
          event.preventDefault();
          disarmChord();
          useUiStore.getState().toggleSidebar();
          return;
        }
      }

      if (
        hasPrimaryMod ||
        event.altKey ||
        uiState.commandPaletteOpen ||
        uiState.vaultManagerOpen ||
        uiState.entryComposerOpen ||
        document.querySelector(
          '[role="dialog"], [role="alertdialog"], [role="listbox"], [role="menu"]',
        ) !== null ||
        isEditable
      ) {
        disarmChord();
        return;
      }

      if (chordArmed) {
        const targetRoute = ROUTE_CHORD_MAP[key];
        disarmChord();
        if (targetRoute) {
          event.preventDefault();
          const store = useUiStore.getState();
          if (targetRoute === "accounts") {
            store.closeAccountRegister();
          }
          store.setActiveRoute(targetRoute);
        }
        return;
      }

      if (event.shiftKey) {
        return;
      }

      if (key === "n") {
        event.preventDefault();
        useUiStore.getState().requestQuickEntry();
        return;
      }

      if (key === "g") {
        chordArmed = true;
        chordTimer = window.setTimeout(() => {
          chordArmed = false;
          chordTimer = null;
        }, CHORD_TIMEOUT_MS);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      disarmChord();
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [status]);
}
