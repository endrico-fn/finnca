import { afterEach, describe, expect, it } from "vitest";
import {
  formatShortcutChord,
  isMacPlatform,
  modifierGlyph,
  platformShortcutKeys,
  primaryModifierLabel,
} from "@/lib/platform";

const originalPlatform = Object.getOwnPropertyDescriptor(window.navigator, "platform");
const originalUserAgent = Object.getOwnPropertyDescriptor(window.navigator, "userAgent");

function setPlatform(platform: string, userAgent: string) {
  Object.defineProperty(window.navigator, "platform", { value: platform, configurable: true });
  Object.defineProperty(window.navigator, "userAgent", { value: userAgent, configurable: true });
}

afterEach(() => {
  if (originalPlatform) {
    Object.defineProperty(window.navigator, "platform", originalPlatform);
  }
  if (originalUserAgent) {
    Object.defineProperty(window.navigator, "userAgent", originalUserAgent);
  }
});

describe("platform shortcut labels", () => {
  it("uses the command glyph on macOS", () => {
    setPlatform("MacIntel", "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)");

    expect(isMacPlatform()).toBe(true);
    expect(primaryModifierLabel()).toBe("⌘");
    expect(modifierGlyph()).toBe("⌘");
    expect(platformShortcutKeys(["Ctrl", "K"])).toEqual(["⌘", "K"]);
    expect(formatShortcutChord(["Ctrl", "Shift", "P"])).toBe("⌘+Shift+P");
  });

  it("keeps Ctrl and caret labels on non-mac platforms", () => {
    setPlatform("Linux x86_64", "Mozilla/5.0 (X11; Linux x86_64)");

    expect(isMacPlatform()).toBe(false);
    expect(primaryModifierLabel()).toBe("Ctrl");
    expect(modifierGlyph()).toBe("^");
    expect(platformShortcutKeys(["Ctrl", "B"])).toEqual(["Ctrl", "B"]);
    expect(formatShortcutChord(["Ctrl", "L"])).toBe("Ctrl+L");
  });
});
