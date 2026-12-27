import { useMemo } from "react";
import { Badge } from "@/components/ui";
import type { ImportProgress, ImportSummary } from "@/lib/bindings";

export interface PortabilityImportResultPanelsProps {
  isImporting: boolean;
  importProgress: ImportProgress | null;
  importSummary: ImportSummary | null;
}

export function PortabilityImportResultPanels({
  isImporting,
  importProgress,
  importSummary,
}: PortabilityImportResultPanelsProps) {
  const importPercent =
    importProgress && importProgress.total > 0
      ? Math.min(100, Math.round((importProgress.processed / importProgress.total) * 100))
      : importSummary
        ? 100
        : 0;

  const keyedImportWarnings = useMemo(() => {
    if (!importSummary || importSummary.warnings.length === 0) {
      return [];
    }
    const counts = new Map<string, number>();
    return importSummary.warnings.map((text) => {
      const occurrence = (counts.get(text) ?? 0) + 1;
      counts.set(text, occurrence);
      return { key: `${text}#${occurrence}`, text };
    });
  }, [importSummary]);

  return (
    <>
      {(isImporting || importProgress) && (
        <div className="space-y-1.5 rounded-xs border border-hairline bg-canvas p-3">
          <div className="flex items-center justify-between font-mono text-label tabular-nums">
            <span className="text-ink-secondary">
              Streaming import: {importProgress?.processed ?? 0} / {importProgress?.total ?? 0} rows
            </span>
            <span className="text-accent">
              {importProgress?.imported ?? 0} imported · {importProgress?.skippedDuplicates ?? 0}{" "}
              skipped ({importPercent}%)
            </span>
          </div>
          <div
            role="progressbar"
            aria-label="Import progress"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={importPercent}
            className="h-1.5 w-full overflow-hidden rounded-xs bg-surface"
          >
            <div
              className="h-full origin-left rounded-none bg-accent transition-transform duration-slow ease-enter"
              style={{
                transform: `scaleX(${Math.min(100, Math.max(0, importPercent)) / 100})`,
              }}
            />
          </div>
        </div>
      )}

      {importSummary && (
        <div className="space-y-2 rounded-xs border border-positive-border bg-positive-subtle px-3 py-2 text-xs text-positive">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>
              Import finished: {importSummary.imported} entry(ies) saved,{" "}
              {importSummary.skippedDuplicates} duplicate(s) skipped.
            </span>
            {importSummary.warnings.length > 0 && (
              <Badge tone="warning" mono size="xs">
                {importSummary.warnings.length} warning(s)
              </Badge>
            )}
          </div>
          {importSummary.warnings.length > 0 && (
            <details
              open
              className="rounded-xs border border-warning-border bg-warning-subtle px-2.5 py-2 text-label text-warning"
            >
              <summary className="cursor-pointer font-mono text-caption font-medium uppercase tracking-wider">
                Import warnings ({importSummary.warnings.length})
              </summary>
              <ul className="mt-1.5 list-disc space-y-0.5 pl-4">
                {keyedImportWarnings.map((item) => (
                  <li key={item.key}>{item.text}</li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
    </>
  );
}
