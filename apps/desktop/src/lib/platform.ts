/**
 * Platform-aware keyboard shortcut labels.
 *
 * Bindings stay written with "Ctrl" as the portable primary modifier and are
 * translated to the native macOS symbol only when rendered.
 */
export function isMacPlatform(): boolean {
  if (typeof navigator === "undefined") {
    return false;
  }
  const platform = navigator.platform ?? "";
  const userAgent = navigator.userAgent ?? "";
  return /Mac|iPhone|iPad|iPod/i.test(platform) || /Macintosh/i.test(userAgent);
}

export function primaryModifierLabel(): string {
  return isMacPlatform() ? "⌘" : "Ctrl";
}

export function modifierGlyph(): string {
  return isMacPlatform() ? "⌘" : "^";
}

export function platformShortcutKeys(keys: readonly string[]): string[] {
  return keys.map((key) => (key === "Ctrl" ? primaryModifierLabel() : key));
}

export function formatShortcutChord(keys: readonly string[]): string {
  return platformShortcutKeys(keys).join("+");
}
