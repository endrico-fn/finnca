import { useEffect } from "react";
import { useUpdaterStore } from "@/stores/updaterStore";

const AUTO_CHECK_DELAY_MS = 4_000;

export function useAutoUpdateCheck(): void {
  const initAppVersion = useUpdaterStore((state) => state.initAppVersion);
  const autoCheckEnabled = useUpdaterStore((state) => state.autoCheckEnabled);
  const checkForUpdates = useUpdaterStore((state) => state.checkForUpdates);

  useEffect(() => {
    void initAppVersion();
  }, [initAppVersion]);

  useEffect(() => {
    if (!autoCheckEnabled) {
      return;
    }
    if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) {
      return;
    }
    const timer = window.setTimeout(() => {
      void checkForUpdates({ silent: true });
    }, AUTO_CHECK_DELAY_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [autoCheckEnabled, checkForUpdates]);
}
