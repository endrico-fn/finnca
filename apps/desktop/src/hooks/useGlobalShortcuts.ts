import { useEffect, useRef } from "react";
import { performManualLock } from "@/hooks/useSessionBridge";
import { useSessionStore } from "@/stores/sessionStore";
import { type AppRoute, useUiStore } from "@/stores/uiStore";

const CHORD_TIMEOUT_MS = 700;

/** Maps second-key chord letters (following `g`) to primary workbench routes. */
export const ROUTE_CHORD_MAP: Record<string, AppRoute> = {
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

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  if (target.isContentEditable) {
    return true;
  }
  const tagName = target.tagName;
  if (tagName === "INPUT" || tagName === "TEXTAREA" || tagName === "SELECT") {
    return true;
  }
  return Boolean(
    target.closest('[contenteditable]:not([contenteditable="false"]), [role="textbox"]'),
  );
}

/**
 * Registers workspace-wide keyboard shortcuts (`Ctrl/Cmd+K`, `Ctrl/Cmd+L`,
 * `Ctrl/Cmd+Shift+P`, `Ctrl/Cmd+B`, `N` quick entry, and `G` navigation chords) while unlocked.
 */
export function useGlobalShortcuts(options?: UseGlobalShortcutsOptions): void {
  const status = useSessionStore((state) => state.status);
  const onLockRef = useRef(options?.onLock);
  onLockRef.current = options?.onLock;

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

      if (hasPrimaryMod && !event.altKey) {
        if (event.shiftKey && key === "p") {
          event.preventDefault();
          disarmChord();
          useUiStore.getState().togglePrivacyMode();
          return;
        }
        if (!event.shiftKey && key === "k") {
          event.preventDefault();
          disarmChord();
          const uiState = useUiStore.getState();
          uiState.setCommandPaletteOpen(!uiState.commandPaletteOpen);
          return;
        }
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
        if (!event.shiftKey && key === "b") {
          event.preventDefault();
          disarmChord();
          useUiStore.getState().toggleSidebar();
          return;
        }
      }

      const uiState = useUiStore.getState();
      if (
        hasPrimaryMod ||
        event.altKey ||
        uiState.commandPaletteOpen ||
        uiState.vaultManagerOpen ||
        uiState.entryComposerOpen ||
        document.querySelector('[role="dialog"]') !== null ||
        isEditableElement(event.target) ||
        isEditableElement(document.activeElement)
      ) {
        disarmChord();
        return;
      }

      if (chordArmed) {
        const targetRoute = ROUTE_CHORD_MAP[key];
        disarmChord();
        if (targetRoute) {
          event.preventDefault();
          useUiStore.getState().setActiveRoute(targetRoute);
        }
        return;
      }

      if (key === "n") {
        event.preventDefault();
        useUiStore.getState().requestQuickEntry();
        return;
      }

      if (event.shiftKey) {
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
