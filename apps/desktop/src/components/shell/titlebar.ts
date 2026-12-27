import { getCurrentWindow } from "@tauri-apps/api/window";
import type { MouseEvent } from "react";

const INTERACTIVE_SELECTOR =
  "button, a, input, select, textarea, [role='button'], [role='checkbox'], [role='menuitem']";

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export async function toggleWindowMaximize(): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }
  try {
    await getCurrentWindow().toggleMaximize();
  } catch {}
}

export function handleTitlebarDoubleClick(event: MouseEvent<HTMLElement>): void {
  const target = event.target;
  if (target instanceof Element && target.closest(INTERACTIVE_SELECTOR)) {
    return;
  }
  void toggleWindowMaximize();
}
