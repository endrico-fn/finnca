import { Channel } from "@tauri-apps/api/core";
import { Download, FolderOpen, Lock, RotateCcw, ShieldCheck } from "lucide-react";
import { useState } from "react";
import {
  AlertBanner,
  Button,
  DateInput,
  FieldError,
  FieldLabel,
  Input,
  Panel,
  PanelBody,
  PanelHeader,
  SegmentedControl,
  Status,
} from "@/components/ui";
import {
  type BackupSummary,
  commands,
  type ExportFormat,
  type ExportProgress_Serialize,
  type ExportSummary,
} from "@/lib/bindings";
import { isValidIsoDate } from "@/lib/dates";
import { formatFinncaError } from "@/lib/format";
import { useSessionStore } from "@/stores/sessionStore";
import { useUiStore } from "@/stores/uiStore";

const EXPORT_FORMAT_META: Record<
  ExportFormat,
  { label: string; extension: string; filterName: string }
> = {
  Csv: { label: "CSV", extension: "csv", filterName: "CSV Ledger" },
  Json: { label: "JSON", extension: "json", filterName: "JSON Ledger" },
  Beancount: {
    label: "Beancount (.beancount)",
    extension: "beancount",
    filterName: "Beancount Journal",
  },
};

const EXPORT_FORMATS: readonly ExportFormat[] = ["Csv", "Json", "Beancount"];

function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) {
    return "0 B";
  }
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function ExportProgressBar({
  label,
  progress,
}: {
  label: string;
  progress: ExportProgress_Serialize | null;
}) {
  const percent = progress?.percent ?? 0;
  return (
    <div className="space-y-1.5 rounded-xs border border-hairline bg-canvas p-2.5">
      <div className="flex items-center justify-between font-mono text-label tabular-nums">
        <span className="text-ink-secondary">{progress?.stage}</span>
        <span className="text-accent">{percent}%</span>
      </div>
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        className="h-1.5 w-full overflow-hidden rounded-xs bg-surface"
      >
        <div
          className="h-full origin-left rounded-none bg-accent transition-transform duration-slow ease-enter"
          style={{ transform: `scaleX(${Math.min(100, Math.max(0, percent)) / 100})` }}
        />
      </div>
    </div>
  );
}

export function PortabilityExportSection() {
  const session = useSessionStore((state) => state.session);
  const pushToast = useUiStore((state) => state.pushToast);
  const setVaultManagerOpen = useUiStore((state) => state.setVaultManagerOpen);

  const [exportFormat, setExportFormat] = useState<ExportFormat>("Csv");
  const [exportDateFrom, setExportDateFrom] = useState("");
  const [exportDateTo, setExportDateTo] = useState("");
  const [exportOutputPath, setExportOutputPath] = useState("");
  const [exportProgress, setExportProgress] = useState<ExportProgress_Serialize | null>(null);
  const [exportSummary, setExportSummary] = useState<ExportSummary | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [isExporting, setIsExporting] = useState(false);

  const [backupDestPath, setBackupDestPath] = useState("");
  const [backupProgress, setBackupProgress] = useState<ExportProgress_Serialize | null>(null);
  const [backupSummary, setBackupSummary] = useState<BackupSummary | null>(null);
  const [backupError, setBackupError] = useState<string | null>(null);
  const [isBackingUp, setIsBackingUp] = useState(false);

  const handleBrowseExportPath = async () => {
    setExportError(null);
    const meta = EXPORT_FORMAT_META[exportFormat];
    try {
      const result = await commands.pickSaveFile({
        title: `Export Ledger (${meta.label})`,
        defaultName: `finnca-ledger.${meta.extension}`,
        filters: [{ name: meta.filterName, extensions: [meta.extension] }],
      });
      if (result.status === "error") {
        setExportError(formatFinncaError(result.error));
        return;
      }
      const selected = result.data;
      if (typeof selected === "string" && selected.length > 0) {
        setExportOutputPath(selected);
        setExportSummary(null);
      }
    } catch {
      setExportError("Native save dialog unavailable. Please retry choosing an export path.");
    }
  };

  const handleExportLedger = async () => {
    const trimmedPath = exportOutputPath.trim();
    if (trimmedPath.length === 0) {
      setExportError("Select an export destination using Save As...");
      return;
    }

    const from = exportDateFrom.trim();
    const to = exportDateTo.trim();
    if (from.length > 0 && !isValidIsoDate(from)) {
      setExportError("From date must be a valid YYYY-MM-DD calendar date.");
      return;
    }
    if (to.length > 0 && !isValidIsoDate(to)) {
      setExportError("To date must be a valid YYYY-MM-DD calendar date.");
      return;
    }
    if (from.length > 0 && to.length > 0 && from > to) {
      setExportError("From date cannot be later than To date.");
      return;
    }

    setExportError(null);
    setExportSummary(null);
    setExportProgress({ stage: "Starting export", percent: 0, outputPath: null });
    setIsExporting(true);
    try {
      const progressChannel = new Channel<ExportProgress_Serialize>((progress) => {
        setExportProgress(progress);
      });

      const result =
        from.length > 0 || to.length > 0
          ? await commands.exportLedgerRange(
              exportFormat,
              trimmedPath,
              from.length > 0 ? from : null,
              to.length > 0 ? to : null,
              progressChannel,
            )
          : await commands.exportLedger(exportFormat, trimmedPath, progressChannel);
      if (result.status === "error") {
        setExportProgress(null);
        setExportError(formatFinncaError(result.error));
        return;
      }

      setExportSummary(result.data);
      setExportProgress(null);
      pushToast({
        tone: "positive",
        title: "Ledger exported",
        description: `${result.data.entryCount} entries written (${result.data.format}).`,
      });
    } catch (error) {
      setExportProgress(null);
      setExportError(error instanceof Error ? error.message : "Failed to export ledger.");
    } finally {
      setIsExporting(false);
    }
  };

  const handleBrowseBackupPath = async () => {
    setBackupError(null);
    try {
      const vaultSlug = (session?.vaultName ?? "finnca")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/(^-|-$)/g, "");
      const result = await commands.pickSaveFile({
        title: "Save Encrypted Vault Backup",
        defaultName: `${vaultSlug || "finnca"}-backup.finnca`,
        filters: [{ name: "Finnca Encrypted Vault", extensions: ["finnca"] }],
      });
      if (result.status === "error") {
        setBackupError(formatFinncaError(result.error));
        return;
      }
      const selected = result.data;
      if (typeof selected === "string" && selected.length > 0) {
        setBackupDestPath(selected);
        setBackupSummary(null);
      }
    } catch {
      setBackupError("Native save dialog unavailable. Please retry choosing a backup path.");
    }
  };

  const handleExportBackup = async () => {
    const trimmedPath = backupDestPath.trim();
    if (trimmedPath.length === 0) {
      setBackupError("Select a backup destination using Save As...");
      return;
    }

    setBackupError(null);
    setBackupSummary(null);
    setBackupProgress({ stage: "Preparing backup", percent: 0, outputPath: null });
    setIsBackingUp(true);
    try {
      const progressChannel = new Channel<ExportProgress_Serialize>((progress) => {
        setBackupProgress(progress);
      });

      const result = await commands.exportEncryptedBackup(trimmedPath, progressChannel);
      if (result.status === "error") {
        setBackupProgress(null);
        setBackupError(formatFinncaError(result.error));
        return;
      }

      setBackupSummary(result.data);
      setBackupProgress(null);
      pushToast({
        tone: "positive",
        title: "Encrypted backup verified",
        description: `${formatByteSize(result.data.sizeBytes)} written to ${result.data.outputPath}`,
      });
    } catch (error) {
      setBackupProgress(null);
      setBackupError(error instanceof Error ? error.message : "Failed to export encrypted backup.");
    } finally {
      setIsBackingUp(false);
    }
  };

  return (
    <div className="grid grid-cols-1 gap-[var(--space-section-gap)] lg:grid-cols-2">
      <Panel>
        <PanelHeader
          title={
            <span className="inline-flex items-center gap-2">
              <Download aria-hidden="true" className="h-4 w-4 text-accent" />
              <span>Export Ledger</span>
            </span>
          }
          description="Write your complete double-entry journal to CSV, JSON, or plaintext Beancount."
        />
        <PanelBody className="space-y-[var(--space-section-gap)]">
          <div className="space-y-1.5">
            <FieldLabel required>Export Format</FieldLabel>
            <SegmentedControl
              ariaLabel="Export ledger format"
              value={exportFormat}
              onValueChange={(value) => {
                setExportFormat(value);
                setExportSummary(null);
                setExportError(null);
              }}
              options={EXPORT_FORMATS.map((fmt) => ({
                value: fmt,
                label: EXPORT_FORMAT_META[fmt].label,
              }))}
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <FieldLabel htmlFor="export-date-from" hint="Optional">
                From Date
              </FieldLabel>
              <DateInput
                id="export-date-from"
                inputSize="sm"
                value={exportDateFrom}
                onValueChange={(next) => {
                  setExportDateFrom(next);
                  setExportError(null);
                  setExportSummary(null);
                }}
                placeholder="YYYY-MM-DD (All history)"
                disabled={isExporting}
              />
            </div>

            <div className="space-y-1.5">
              <FieldLabel htmlFor="export-date-to" hint="Optional">
                To Date
              </FieldLabel>
              <DateInput
                id="export-date-to"
                inputSize="sm"
                value={exportDateTo}
                onValueChange={(next) => {
                  setExportDateTo(next);
                  setExportError(null);
                  setExportSummary(null);
                }}
                placeholder="YYYY-MM-DD (Through latest)"
                disabled={isExporting}
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <FieldLabel htmlFor="export-output-path" required>
              Destination File Path
            </FieldLabel>
            <div className="flex items-center gap-2">
              <Input
                id="export-output-path"
                mono
                readOnly
                value={exportOutputPath}
                onClick={() => {
                  if (!isExporting) {
                    void handleBrowseExportPath();
                  }
                }}
                placeholder={`Click Save As... to choose a .${exportFormat.toLowerCase()} destination`}
                invalid={Boolean(exportError)}
                aria-describedby={exportError ? "export-error" : undefined}
                containerClassName="flex-1"
                className="cursor-pointer"
                disabled={isExporting}
              />
              <Button
                type="button"
                variant="secondary"
                size="md"
                leftIcon={<FolderOpen className="h-3.5 w-3.5" />}
                onClick={() => void handleBrowseExportPath()}
                disabled={isExporting}
              >
                Save As...
              </Button>
            </div>
          </div>

          {(isExporting || exportProgress) && (
            <ExportProgressBar label="Export ledger progress" progress={exportProgress} />
          )}

          {exportSummary && (
            <AlertBanner tone="positive" role="status" className="px-3 py-2 font-mono text-label">
              Exported {exportSummary.entryCount} journal entry(ies) ({exportSummary.format}) →{" "}
              {exportSummary.outputPath}
            </AlertBanner>
          )}

          <FieldError id="export-error">{exportError}</FieldError>

          <Button
            type="button"
            variant="primary"
            size="sm"
            leftIcon={<Download className="h-3.5 w-3.5" />}
            loading={isExporting}
            onClick={() => void handleExportLedger()}
            className="w-full"
          >
            Export
          </Button>
        </PanelBody>
      </Panel>

      <Panel>
        <PanelHeader
          title={
            <span className="inline-flex items-center gap-2">
              <Lock aria-hidden="true" className="h-4 w-4 text-accent" />
              <span>Encrypted Vault Backup</span>
            </span>
          }
          description="Checkpoints the encrypted WAL, verifies SQLCipher HMAC integrity, and writes a portable .finnca copy."
        />
        <PanelBody className="space-y-[var(--space-section-gap)]">
          <div className="space-y-1.5">
            <FieldLabel htmlFor="backup-dest-path" required>
              Backup Destination (.finnca)
            </FieldLabel>
            <div className="flex items-center gap-2">
              <Input
                id="backup-dest-path"
                mono
                readOnly
                value={backupDestPath}
                onClick={() => {
                  if (!isBackingUp) {
                    void handleBrowseBackupPath();
                  }
                }}
                placeholder="Click Save As... to choose a .finnca backup destination"
                invalid={Boolean(backupError)}
                aria-describedby={backupError ? "backup-error" : undefined}
                containerClassName="flex-1"
                className="cursor-pointer"
                disabled={isBackingUp}
              />
              <Button
                type="button"
                variant="secondary"
                size="md"
                leftIcon={<FolderOpen className="h-3.5 w-3.5" />}
                onClick={() => void handleBrowseBackupPath()}
                disabled={isBackingUp}
              >
                Save As...
              </Button>
            </div>
          </div>

          {(isBackingUp || backupProgress) && (
            <ExportProgressBar label="Encrypted backup progress" progress={backupProgress} />
          )}

          {backupSummary && (
            <div className="space-y-1.5 rounded-xs border border-positive-border bg-positive-subtle p-3">
              <div className="flex items-center justify-between gap-2">
                <Status
                  tone={backupSummary.integrityVerified ? "positive" : "warning"}
                  label={backupSummary.integrityVerified ? "INTEGRITY VERIFIED" : "CHECK WARNING"}
                />
                <span className="font-mono text-label text-ink tabular-nums">
                  {formatByteSize(backupSummary.sizeBytes)} ({backupSummary.sizeBytes} bytes)
                </span>
              </div>
              <p className="truncate font-mono text-label text-ink-secondary">
                {backupSummary.outputPath}
              </p>
            </div>
          )}

          <FieldError id="backup-error">{backupError}</FieldError>

          <Button
            type="button"
            variant="secondary"
            size="sm"
            leftIcon={<ShieldCheck className="h-3.5 w-3.5 text-accent" />}
            loading={isBackingUp}
            onClick={() => void handleExportBackup()}
            className="w-full"
          >
            Export Encrypted Backup (.finnca)
          </Button>

          <div className="border-t border-hairline pt-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="space-y-0.5">
                <p className="text-label font-medium text-ink">Restore Encrypted Backup</p>
                <p className="text-caption text-ink-muted">
                  Register and open an existing .finnca vault backup via Vault Manager.
                </p>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                leftIcon={<RotateCcw className="h-3.5 w-3.5" />}
                onClick={() => setVaultManagerOpen(true, "import")}
                disabled={isBackingUp}
              >
                Restore / Open Backup
              </Button>
            </div>
          </div>
        </PanelBody>
      </Panel>
    </div>
  );
}
