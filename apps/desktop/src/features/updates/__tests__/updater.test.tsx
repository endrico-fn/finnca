import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { clearPendingUpdateHandleForTests, useUpdaterStore } from "@/stores/updaterStore";
import { UpdateDialog } from "../UpdateDialog";

describe("updaterStore and UpdateDialog", () => {
  beforeEach(() => {
    clearPendingUpdateHandleForTests();
    useUpdaterStore.setState({
      currentVersion: "0.2.0",
      status: "idle",
      availableUpdate: null,
      downloadedBytes: 0,
      totalBytes: null,
      error: null,
      lastCheckedAt: null,
      autoCheckEnabled: true,
      dialogOpen: false,
    });
  });

  it("handles update checks gracefully outside the Tauri runtime", async () => {
    await useUpdaterStore.getState().checkForUpdates({ silent: false });
    expect(useUpdaterStore.getState().status).toBe("unsupported");
    expect(useUpdaterStore.getState().lastCheckedAt).not.toBeNull();
  });

  it("persists auto-check toggle changes", () => {
    useUpdaterStore.getState().setAutoCheckEnabled(false);
    expect(useUpdaterStore.getState().autoCheckEnabled).toBe(false);
    useUpdaterStore.getState().setAutoCheckEnabled(true);
    expect(useUpdaterStore.getState().autoCheckEnabled).toBe(true);
  });

  it("renders release details and progress state inside UpdateDialog", () => {
    useUpdaterStore.setState({
      status: "downloading",
      availableUpdate: {
        version: "0.2.1",
        date: "2027-01-03T12:00:00Z",
        body: "- Fixed modal layout\n- Improved motion curves",
      },
      downloadedBytes: 10 * 1024 * 1024,
      totalBytes: 20 * 1024 * 1024,
      dialogOpen: true,
    });

    render(<UpdateDialog />);

    expect(screen.getByText("Software Update")).toBeInTheDocument();
    expect(screen.getByText("v0.2.0")).toBeInTheDocument();
    expect(screen.getByText("v0.2.1")).toBeInTheDocument();
    expect(screen.getByText("50%")).toBeInTheDocument();
    expect(screen.getByText(/Fixed modal layout/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Downloading/i })).toBeDisabled();
  });
});
