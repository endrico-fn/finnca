import type { KeyboardEvent } from "react";

/** Returns a keydown handler that activates a row on Enter or Space (WAI-ARIA button semantics). */
export function activateOnEnterOrSpace(activate: () => void) {
  return (event: KeyboardEvent<HTMLElement>) => {
    if (event.target !== event.currentTarget) {
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      activate();
    }
  };
}

export function isEditableKeyboardTarget(target: EventTarget | null): boolean {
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
