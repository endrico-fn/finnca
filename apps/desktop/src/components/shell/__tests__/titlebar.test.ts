import type { MouseEvent } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const toggleMaximize = vi.fn(async () => {});

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ toggleMaximize }),
}));

import {
  handleTitlebarDoubleClick,
  isTauriRuntime,
  toggleWindowMaximize,
} from "@/components/shell/titlebar";

type TauriWindow = Window & { __TAURI_INTERNALS__?: unknown };

function doubleClick(target: Element) {
  handleTitlebarDoubleClick({ target } as unknown as MouseEvent<HTMLElement>);
}

afterEach(() => {
  delete (window as TauriWindow).__TAURI_INTERNALS__;
  toggleMaximize.mockClear();
  vi.restoreAllMocks();
});

describe("titlebar window controls", () => {
  it("detects the Tauri runtime through __TAURI_INTERNALS__", () => {
    expect(isTauriRuntime()).toBe(false);
    (window as TauriWindow).__TAURI_INTERNALS__ = {};
    expect(isTauriRuntime()).toBe(true);
  });

  it("does not call the native window outside Tauri", async () => {
    await toggleWindowMaximize();
    expect(toggleMaximize).not.toHaveBeenCalled();
  });

  it("toggles maximize on non-interactive double clicks inside Tauri", async () => {
    (window as TauriWindow).__TAURI_INTERNALS__ = {};
    const header = document.createElement("header");
    const label = document.createElement("span");
    header.append(label);

    doubleClick(label);
    await vi.waitFor(() => expect(toggleMaximize).toHaveBeenCalledTimes(1));
  });

  it("ignores double clicks on interactive controls", async () => {
    (window as TauriWindow).__TAURI_INTERNALS__ = {};
    const header = document.createElement("header");
    const button = document.createElement("button");
    const icon = document.createElement("span");
    button.append(icon);
    header.append(button);

    doubleClick(button);
    doubleClick(icon);
    await Promise.resolve();
    expect(toggleMaximize).not.toHaveBeenCalled();
  });
});
