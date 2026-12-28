import { useCallback } from "react";
import { commands } from "@/lib/bindings";
import { formatFinncaError } from "@/lib/format";
import { useUiStore } from "@/stores/uiStore";
import {
  buildReportExportFilename,
  downloadTextFile,
  type ReportExportPayload,
  serializeReportToCsv,
  serializeReportToJson,
} from "./reportExport";

export type ReportExportFormat = "csv" | "json";

export function useReportExport(payload: ReportExportPayload | null) {
  const pushToast = useUiStore((state) => state.pushToast);

  return useCallback(
    async (format: ReportExportFormat) => {
      if (!payload) {
        return;
      }
      const filename = buildReportExportFilename(payload, format);
      const content =
        format === "csv" ? serializeReportToCsv(payload) : serializeReportToJson(payload);
      const mimeType =
        format === "csv" ? "text/csv;charset=utf-8;" : "application/json;charset=utf-8;";

      try {
        const saveChoice = await commands.pickSaveFile({
          title: `Export ${format.toUpperCase()} Report`,
          defaultName: filename,
          filters: [
            {
              name: format === "csv" ? "CSV Report" : "JSON Report",
              extensions: [format],
            },
          ],
        });
        if (saveChoice.status === "error") {
          pushToast({
            tone: "negative",
            title: `Export ${format.toUpperCase()} failed`,
            description: formatFinncaError(saveChoice.error),
          });
          return;
        }
        if (!saveChoice.data) {
          return;
        }
        const written = await commands.exportReportFile(saveChoice.data, format, content);
        if (written.status === "error") {
          pushToast({
            tone: "negative",
            title: `Export ${format.toUpperCase()} failed`,
            description: formatFinncaError(written.error),
          });
          return;
        }
        pushToast({
          tone: "positive",
          title: `Exported ${format.toUpperCase()}`,
          description: written.data,
        });
      } catch (error) {
        const isDesktopHost = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
        if (isDesktopHost) {
          pushToast({
            tone: "negative",
            title: `Export ${format.toUpperCase()} failed`,
            description: error instanceof Error ? error.message : "Failed to write report file.",
          });
          return;
        }
        downloadTextFile(filename, content, mimeType);
        pushToast({
          tone: "positive",
          title: `Exported ${format.toUpperCase()}`,
          description: filename,
        });
      }
    },
    [payload, pushToast],
  );
}
