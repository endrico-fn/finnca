import { useQuery } from "@tanstack/react-query";
import { Channel } from "@tauri-apps/api/core";
import { Download, Eye, FolderOpen, Lock, Play, ShieldCheck, Upload } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import {
  AccountPathDisplay,
  AccountPathPicker,
  Badge,
  Button,
  FieldError,
  FieldLabel,
  Input,
  Panel,
  PanelBody,
  PanelHeader,
  Status,
  Tabs,
  TabsList,
  TabsTrigger,
} from "@/components/ui";
import { ACCOUNTS_QUERY_KEY, accountListQueryKey } from "@/features/accounts/queryKeys";
import { LEDGER_QUERY_KEY, TAGS_QUERY_KEY } from "@/features/ledger/queryKeys";
import { PLANNING_QUERY_KEY } from "@/features/planning/queryKeys";
import {
  type BackupSummary,
  type CsvColumnMapping_Serialize,
  type CurrencyDef,
  commands,
  type ExportFormat,
  type ExportProgress_Serialize,
  type ExportSummary,
  type ImportFormat,
  type ImportPreviewResult_Serialize,
  type ImportProgress,
  type ImportSummary,
} from "@/lib/bindings";
import { cn } from "@/lib/cn";
import { currenciesCatalogQueryKey, fetchCurrenciesFromIpc } from "@/lib/currencies";
import { formatFinncaError, formatMinorMoney } from "@/lib/format";
import { queryClient } from "@/lib/queryClient";
import { useSessionStore } from "@/stores/sessionStore";
import { useUiStore } from "@/stores/uiStore";

const IMPORT_FORMAT_META: Record<ImportFormat, { label: string; extensions: string[] }> = {
  Csv: { label: "CSV", extensions: ["csv", "tsv", "txt"] },
  Ofx: { label: "OFX / QFX", extensions: ["ofx", "qfx"] },
  Beancount: { label: "Beancount", extensions: ["beancount", "bean", "txt"] },
};

const IMPORT_FORMATS: readonly ImportFormat[] = ["Csv", "Ofx", "Beancount"];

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

function parseOptionalCol(raw: string): { valid: boolean; value: number | null } {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { valid: true, value: null };
  }
  const num = Number(trimmed);
  if (!Number.isInteger(num) || num < 0) {
    return { valid: false, value: null };
  }
  return { valid: true, value: num };
}

function parseRequiredCol(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return null;
  }
  const num = Number(trimmed);
  if (!Number.isInteger(num) || num < 0) {
    return null;
  }
  return num;
}

/**
 * Streaming Import Wizard (CSV, OFX/QFX, Beancount), Ledger Export (CSV, JSON, Beancount),
 * and WAL-checkpointed Encrypted `.finnca` Backup panel powered by Tauri IPC Channels.
 */
export function PortabilityPanel() {
  const session = useSessionStore((state) => state.session);
  const privacyMode = useUiStore((state) => state.privacyMode);
  const pushToast = useUiStore((state) => state.pushToast);
  const vaultId = session?.vaultId;

  const [importFormat, setImportFormat] = useState<ImportFormat>("Csv");
  const [importFilePath, setImportFilePath] = useState("");
  const [sourceAccountId, setSourceAccountId] = useState("");
  const [fallbackExpenseAccountId, setFallbackExpenseAccountId] = useState("");
  const [fallbackIncomeAccountId, setFallbackIncomeAccountId] = useState("");

  const [autoDetectCsv, setAutoDetectCsv] = useState(true);
  const [dateColText, setDateColText] = useState("0");
  const [descriptionColText, setDescriptionColText] = useState("1");
  const [payeeColText, setPayeeColText] = useState("");
  const [amountColText, setAmountColText] = useState("2");
  const [currencyColText, setCurrencyColText] = useState("");
  const [csvHasHeader, setCsvHasHeader] = useState(true);

  const [skipDuplicates, setSkipDuplicates] = useState(true);
  const [applyRules, setApplyRules] = useState(true);
  const [previewResult, setPreviewResult] = useState<ImportPreviewResult_Serialize | null>(null);
  const [importProgress, setImportProgress] = useState<ImportProgress | null>(null);
  const [importSummary, setImportSummary] = useState<ImportSummary | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [isPreviewing, setIsPreviewing] = useState(false);
  const [isImporting, setIsImporting] = useState(false);

  const [exportFormat, setExportFormat] = useState<ExportFormat>("Csv");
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

  const accountsQuery = useQuery({
    queryKey: accountListQueryKey(vaultId, false, false),
    enabled: Boolean(session),
    queryFn: async () => {
      const result = await commands.listAccounts({
        accountType: null,
        search: null,
        includeArchived: false,
        includeSystem: false,
      });
      if (result.status === "error") {
        throw new Error(formatFinncaError(result.error));
      }
      return result.data;
    },
  });

  const currenciesQuery = useQuery({
    queryKey: currenciesCatalogQueryKey(vaultId),
    enabled: Boolean(session),
    queryFn: fetchCurrenciesFromIpc,
  });

  const accounts = accountsQuery.data ?? [];
  const currencyByCode = useMemo(() => {
    const map = new Map<string, CurrencyDef>();
    for (const currency of currenciesQuery.data ?? []) {
      map.set(currency.code, currency);
    }
    return map;
  }, [currenciesQuery.data]);

  useEffect(() => {
    if (accounts.length === 0) {
      return;
    }
    if (!fallbackExpenseAccountId) {
      const firstExpense = accounts.find(
        (a) => !a.isSystem && !a.isArchived && a.accountType === "Expense",
      );
      if (firstExpense) {
        setFallbackExpenseAccountId(firstExpense.id);
      }
    }
    if (!fallbackIncomeAccountId) {
      const firstIncome = accounts.find(
        (a) => !a.isSystem && !a.isArchived && a.accountType === "Income",
      );
      if (firstIncome) {
        setFallbackIncomeAccountId(firstIncome.id);
      }
    }
  }, [accounts, fallbackExpenseAccountId, fallbackIncomeAccountId]);

  const buildCsvMapping = (): {
    mapping: CsvColumnMapping_Serialize | null;
    error: string | null;
  } => {
    if (importFormat !== "Csv" || autoDetectCsv) {
      return { mapping: null, error: null };
    }
    const dateCol = parseRequiredCol(dateColText);
    const descriptionCol = parseRequiredCol(descriptionColText);
    const amountCol = parseRequiredCol(amountColText);
    const payeeParsed = parseOptionalCol(payeeColText);
    const currencyParsed = parseOptionalCol(currencyColText);

    if (
      dateCol === null ||
      descriptionCol === null ||
      amountCol === null ||
      !payeeParsed.valid ||
      !currencyParsed.valid
    ) {
      return {
        mapping: null,
        error: "CSV column indices must be non-negative whole integers.",
      };
    }

    return {
      mapping: {
        dateCol,
        descriptionCol,
        payeeCol: payeeParsed.value,
        amountCol,
        currencyCol: currencyParsed.value,
        hasHeader: csvHasHeader,
        delimiter: null,
      },
      error: null,
    };
  };

  const handleBrowseImportFile = async () => {
    setImportError(null);
    const formatMeta = IMPORT_FORMAT_META[importFormat];
    try {
      const result = await commands.pickOpenFile({
        title: `Select ${formatMeta.label} Statement`,
        defaultName: null,
        filters: [{ name: `${formatMeta.label} Statement`, extensions: formatMeta.extensions }],
      });
      if (result.status === "error") {
        setImportError(formatFinncaError(result.error));
        return;
      }
      const selected = result.data;
      if (typeof selected === "string" && selected.length > 0) {
        setImportFilePath(selected);
        setPreviewResult(null);
        setImportSummary(null);
      }
    } catch {
      setImportError("Native file dialog unavailable. Enter the source file path manually.");
    }
  };

  const handlePreviewImport = async () => {
    const trimmedPath = importFilePath.trim();
    if (trimmedPath.length === 0) {
      setImportError("Select or enter an import file path.");
      return;
    }

    const { mapping, error: mappingError } = buildCsvMapping();
    if (mappingError) {
      setImportError(mappingError);
      return;
    }

    setImportError(null);
    setImportSummary(null);
    setIsPreviewing(true);
    try {
      const result = await commands.previewImport({
        format: importFormat,
        filePath: trimmedPath,
        sourceAccountId: sourceAccountId || null,
        csvMapping: mapping,
      });

      if (result.status === "error") {
        setImportError(formatFinncaError(result.error));
        return;
      }
      setPreviewResult(result.data);
    } catch (error) {
      setImportError(error instanceof Error ? error.message : "Failed to preview import file.");
    } finally {
      setIsPreviewing(false);
    }
  };

  const handleRunImport = async () => {
    const trimmedPath = importFilePath.trim();
    if (trimmedPath.length === 0) {
      setImportError("Select or enter an import file path.");
      return;
    }
    if (!sourceAccountId) {
      setImportError("Select a Source Account for imported cash flows.");
      return;
    }
    if (!fallbackExpenseAccountId || !fallbackIncomeAccountId) {
      setImportError("Select both Fallback Expense and Fallback Income accounts.");
      return;
    }

    const { mapping, error: mappingError } = buildCsvMapping();
    if (mappingError) {
      setImportError(mappingError);
      return;
    }

    setImportError(null);
    setImportSummary(null);
    setImportProgress({
      processed: 0,
      total: previewResult?.totalRows ?? 0,
      imported: 0,
      skippedDuplicates: 0,
    });
    setIsImporting(true);
    try {
      const progressChannel = new Channel<ImportProgress>((progress) => {
        setImportProgress(progress);
      });

      const result = await commands.executeImport(
        {
          format: importFormat,
          filePath: trimmedPath,
          sourceAccountId,
          fallbackExpenseAccountId,
          fallbackIncomeAccountId,
          csvMapping: mapping,
          skipDuplicates,
          applyRules,
        },
        progressChannel,
      );

      if (result.status === "error") {
        setImportError(formatFinncaError(result.error));
        return;
      }

      setImportSummary(result.data);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: LEDGER_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: ACCOUNTS_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: TAGS_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: PLANNING_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: ["reports"] }),
      ]);

      pushToast({
        tone: "positive",
        title: "Import complete",
        description: `Imported ${result.data.imported} entry(ies), skipped ${result.data.skippedDuplicates} duplicate(s).`,
      });
    } catch (error) {
      setImportError(error instanceof Error ? error.message : "Failed to execute import.");
    } finally {
      setIsImporting(false);
    }
  };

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
      setExportError("Native save dialog unavailable. Enter the destination path manually.");
    }
  };

  const handleExportLedger = async () => {
    const trimmedPath = exportOutputPath.trim();
    if (trimmedPath.length === 0) {
      setExportError("Specify an export output file path.");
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

      const result = await commands.exportLedger(exportFormat, trimmedPath, progressChannel);
      if (result.status === "error") {
        setExportError(formatFinncaError(result.error));
        return;
      }

      setExportSummary(result.data);
      pushToast({
        tone: "positive",
        title: "Ledger exported",
        description: `${result.data.entryCount} entries written (${result.data.format}).`,
      });
    } catch (error) {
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
      setBackupError("Native save dialog unavailable. Enter the backup file path manually.");
    }
  };

  const handleExportBackup = async () => {
    const trimmedPath = backupDestPath.trim();
    if (trimmedPath.length === 0) {
      setBackupError("Specify a destination path for the encrypted .finnca backup.");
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
        setBackupError(formatFinncaError(result.error));
        return;
      }

      setBackupSummary(result.data);
      pushToast({
        tone: "positive",
        title: "Encrypted backup verified",
        description: `${formatByteSize(result.data.sizeBytes)} written to ${result.data.outputPath}`,
      });
    } catch (error) {
      setBackupError(error instanceof Error ? error.message : "Failed to export encrypted backup.");
    } finally {
      setIsBackingUp(false);
    }
  };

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
    <div className="space-y-5">
      {/* 1. Streaming Import Wizard */}
      <Panel>
        <PanelHeader
          title={
            <span className="inline-flex items-center gap-2">
              <Upload aria-hidden="true" className="h-4 w-4 text-accent" />
              <span>Import Wizard</span>
            </span>
          }
          description="Dry-run preview with automation rule categorization, duplicate checks, and streaming import."
          actions={
            <Tabs
              value={importFormat}
              onValueChange={(value) => {
                setImportFormat(value as ImportFormat);
                setPreviewResult(null);
                setImportSummary(null);
                setImportError(null);
              }}
            >
              <TabsList variant="segmented" aria-label="Import file format">
                {IMPORT_FORMATS.map((fmt) => (
                  <TabsTrigger key={fmt} value={fmt}>
                    {IMPORT_FORMAT_META[fmt].label}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
          }
        />
        <PanelBody className="space-y-4">
          <div className="space-y-1.5">
            <FieldLabel htmlFor="import-file-path" required>
              Source File Path
            </FieldLabel>
            <div className="flex items-center gap-2">
              <Input
                id="import-file-path"
                mono
                value={importFilePath}
                onChange={(event) => {
                  setImportFilePath(event.target.value);
                  setImportError(null);
                }}
                placeholder={
                  importFormat === "Csv"
                    ? "/path/to/bank-statement.csv"
                    : importFormat === "Ofx"
                      ? "/path/to/statement.ofx"
                      : "/path/to/ledger.beancount"
                }
                containerClassName="flex-1"
                disabled={isPreviewing || isImporting}
              />
              <Button
                type="button"
                variant="secondary"
                size="md"
                leftIcon={<FolderOpen className="h-3.5 w-3.5" />}
                onClick={() => void handleBrowseImportFile()}
                disabled={isPreviewing || isImporting}
              >
                Browse...
              </Button>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <div className="space-y-1.5">
              <FieldLabel htmlFor="import-source-account" required>
                Source Account
              </FieldLabel>
              <AccountPathPicker
                id="import-source-account"
                ariaLabel="Source Account"
                accounts={accounts}
                allowedTypes={["Asset", "Liability"]}
                value={sourceAccountId}
                onValueChange={(nextId) => {
                  setSourceAccountId(nextId);
                  setImportError(null);
                }}
                placeholder="Select bank / card..."
                disabled={isPreviewing || isImporting}
              />
            </div>

            <div className="space-y-1.5">
              <FieldLabel htmlFor="import-fallback-expense" required>
                Fallback Expense Account
              </FieldLabel>
              <AccountPathPicker
                id="import-fallback-expense"
                ariaLabel="Fallback Expense Account"
                accounts={accounts}
                allowedTypes={["Expense"]}
                value={fallbackExpenseAccountId}
                onValueChange={(nextId) => {
                  setFallbackExpenseAccountId(nextId);
                  setImportError(null);
                }}
                placeholder="Select fallback expense..."
                disabled={isPreviewing || isImporting}
              />
            </div>

            <div className="space-y-1.5">
              <FieldLabel htmlFor="import-fallback-income" required>
                Fallback Income Account
              </FieldLabel>
              <AccountPathPicker
                id="import-fallback-income"
                ariaLabel="Fallback Income Account"
                accounts={accounts}
                allowedTypes={["Income"]}
                value={fallbackIncomeAccountId}
                onValueChange={(nextId) => {
                  setFallbackIncomeAccountId(nextId);
                  setImportError(null);
                }}
                placeholder="Select fallback income..."
                disabled={isPreviewing || isImporting}
              />
            </div>
          </div>

          {importFormat === "Csv" && (
            <div className="space-y-3 rounded-sm border border-hairline bg-canvas/70 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-mono text-[10px] font-medium uppercase tracking-wider text-ink-muted">
                  CSV Column Mapping (0-indexed)
                </span>
                <label className="inline-flex items-center gap-2 text-xs text-ink-secondary cursor-pointer">
                  <input
                    id="csv-auto-detect"
                    type="checkbox"
                    checked={autoDetectCsv}
                    onChange={(event) => setAutoDetectCsv(event.target.checked)}
                    disabled={isPreviewing || isImporting}
                    className="h-3.5 w-3.5 rounded-xs border-hairline-strong bg-surface accent-accent"
                  />
                  <span>Auto-detect from CSV headers</span>
                </label>
              </div>

              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
                <div className="space-y-1">
                  <FieldLabel htmlFor="csv-date-col">Date Col</FieldLabel>
                  <Input
                    id="csv-date-col"
                    inputSize="sm"
                    mono
                    value={dateColText}
                    onChange={(event) => {
                      setAutoDetectCsv(false);
                      setDateColText(event.target.value);
                    }}
                    disabled={isPreviewing || isImporting}
                  />
                </div>

                <div className="space-y-1">
                  <FieldLabel htmlFor="csv-desc-col">Description Col</FieldLabel>
                  <Input
                    id="csv-desc-col"
                    inputSize="sm"
                    mono
                    value={descriptionColText}
                    onChange={(event) => {
                      setAutoDetectCsv(false);
                      setDescriptionColText(event.target.value);
                    }}
                    disabled={isPreviewing || isImporting}
                  />
                </div>

                <div className="space-y-1">
                  <FieldLabel htmlFor="csv-payee-col">Payee Col</FieldLabel>
                  <Input
                    id="csv-payee-col"
                    inputSize="sm"
                    mono
                    value={payeeColText}
                    onChange={(event) => {
                      setAutoDetectCsv(false);
                      setPayeeColText(event.target.value);
                    }}
                    placeholder="Optional"
                    disabled={isPreviewing || isImporting}
                  />
                </div>

                <div className="space-y-1">
                  <FieldLabel htmlFor="csv-amount-col">Amount Col</FieldLabel>
                  <Input
                    id="csv-amount-col"
                    inputSize="sm"
                    mono
                    value={amountColText}
                    onChange={(event) => {
                      setAutoDetectCsv(false);
                      setAmountColText(event.target.value);
                    }}
                    disabled={isPreviewing || isImporting}
                  />
                </div>

                <div className="space-y-1">
                  <FieldLabel htmlFor="csv-currency-col">Currency Col</FieldLabel>
                  <Input
                    id="csv-currency-col"
                    inputSize="sm"
                    mono
                    value={currencyColText}
                    onChange={(event) => {
                      setAutoDetectCsv(false);
                      setCurrencyColText(event.target.value);
                    }}
                    placeholder="Optional"
                    disabled={isPreviewing || isImporting}
                  />
                </div>

                <div className="flex items-end pb-1.5">
                  <label className="inline-flex items-center gap-2 text-xs text-ink-secondary cursor-pointer">
                    <input
                      id="csv-has-header"
                      type="checkbox"
                      checked={csvHasHeader}
                      onChange={(event) => {
                        setAutoDetectCsv(false);
                        setCsvHasHeader(event.target.checked);
                      }}
                      disabled={isPreviewing || isImporting}
                      className="h-3.5 w-3.5 rounded-xs border-hairline-strong bg-surface accent-accent"
                    />
                    <span>Has Header</span>
                  </label>
                </div>
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-4">
              <label className="inline-flex items-center gap-2 text-xs text-ink-secondary cursor-pointer">
                <input
                  id="import-skip-duplicates"
                  type="checkbox"
                  checked={skipDuplicates}
                  onChange={(event) => setSkipDuplicates(event.target.checked)}
                  disabled={isImporting}
                  className="h-3.5 w-3.5 rounded-xs border-hairline-strong bg-surface accent-accent"
                />
                <span>Skip Duplicates</span>
              </label>

              <label className="inline-flex items-center gap-2 text-xs text-ink-secondary cursor-pointer">
                <input
                  id="import-apply-rules"
                  type="checkbox"
                  checked={applyRules}
                  onChange={(event) => setApplyRules(event.target.checked)}
                  disabled={isImporting}
                  className="h-3.5 w-3.5 rounded-xs border-hairline-strong bg-surface accent-accent"
                />
                <span>Apply Rules</span>
              </label>
            </div>

            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                leftIcon={<Eye className="h-3.5 w-3.5" />}
                loading={isPreviewing}
                disabled={isImporting}
                onClick={() => void handlePreviewImport()}
              >
                Preview Import
              </Button>
              <Button
                type="button"
                variant="primary"
                size="sm"
                leftIcon={<Play className="h-3.5 w-3.5" />}
                loading={isImporting}
                disabled={isPreviewing}
                onClick={() => void handleRunImport()}
              >
                Run Import
              </Button>
            </div>
          </div>

          <FieldError>{importError}</FieldError>

          {(isImporting || importProgress) && (
            <div className="space-y-1.5 rounded-sm border border-hairline bg-canvas p-3">
              <div className="flex items-center justify-between font-mono text-[11px] tabular-nums">
                <span className="text-ink-secondary">
                  Streaming import: {importProgress?.processed ?? 0} / {importProgress?.total ?? 0}{" "}
                  rows
                </span>
                <span className="text-accent">
                  {importProgress?.imported ?? 0} imported ·{" "}
                  {importProgress?.skippedDuplicates ?? 0} skipped ({importPercent}%)
                </span>
              </div>
              <div
                role="progressbar"
                aria-label="Import progress"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={importPercent}
                className="h-1.5 w-full overflow-hidden rounded-full bg-surface"
              >
                <div
                  className="h-full rounded-full bg-accent transition-all"
                  style={{ width: `${importPercent}%` }}
                />
              </div>
            </div>
          )}

          {importSummary && (
            <div className="space-y-2 rounded-sm border border-positive-border bg-positive-subtle px-3 py-2 text-xs text-positive">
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
                  className="rounded-sm border border-warning-border bg-warning-subtle px-2.5 py-2 text-[11px] text-warning"
                >
                  <summary className="cursor-pointer font-mono text-[10px] font-medium uppercase tracking-wider">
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

          {previewResult && (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone="neutral" mono size="xs">
                    {previewResult.format}
                  </Badge>
                  <Badge tone="accent" mono size="xs">
                    {previewResult.totalRows} candidate row(s)
                  </Badge>
                  {previewResult.duplicateCount > 0 && (
                    <Badge tone="warning" mono size="xs">
                      {previewResult.duplicateCount} duplicate(s)
                    </Badge>
                  )}
                </div>
              </div>

              {previewResult.warnings.length > 0 && (
                <div className="rounded-sm border border-warning-border bg-warning-subtle px-3 py-2 text-[11px] text-warning">
                  {previewResult.warnings.join(" · ")}
                </div>
              )}

              <div className="max-h-72 overflow-auto rounded-sm border border-hairline bg-canvas">
                <table className="w-full min-w-[760px] border-collapse text-left text-xs">
                  <thead className="sticky top-0 bg-elevated">
                    <tr className="border-b border-hairline font-mono text-[10px] uppercase tracking-wider text-ink-muted">
                      <th className="px-3 py-2 font-medium">Date</th>
                      <th className="px-3 py-2 font-medium">Payee / Description</th>
                      <th className="px-3 py-2 text-right font-medium">Amount</th>
                      <th className="px-3 py-2 font-medium">Suggested Account</th>
                      <th className="px-3 py-2 font-medium">Rule Match</th>
                      <th className="px-3 py-2 text-right font-medium">Duplicate</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-hairline">
                    {previewResult.rows.map((row) => {
                      const ccy = currencyByCode.get(row.currencyCode);
                      return (
                        <tr key={row.rowIndex} className="hover:bg-hover/40">
                          <td className="px-3 py-2 font-mono text-ink-secondary tabular-nums">
                            {row.entryDate}
                          </td>
                          <td className="px-3 py-2">
                            <div className="font-medium text-ink">
                              {row.payee.trim() || row.description.trim() || "—"}
                            </div>
                            {row.payee.trim() && row.description.trim() && (
                              <div className="truncate text-[11px] text-ink-muted">
                                {row.description}
                              </div>
                            )}
                          </td>
                          <td
                            className={cn(
                              "px-3 py-2 text-right font-mono font-medium tabular-nums",
                              privacyMode
                                ? "text-ink"
                                : row.amountMinor < 0
                                  ? "text-negative"
                                  : "text-positive",
                            )}
                          >
                            {formatMinorMoney(
                              row.amountMinor,
                              ccy?.exponent ?? 2,
                              ccy?.symbol ?? row.currencyCode,
                              { showSign: true, privacyBlur: privacyMode },
                            )}
                          </td>
                          <td className="px-3 py-2">
                            {row.suggestedAccountPath ? (
                              <AccountPathDisplay path={row.suggestedAccountPath} compact />
                            ) : (
                              <span className="font-mono text-[11px] text-ink-muted">Fallback</span>
                            )}
                          </td>
                          <td className="px-3 py-2">
                            <div className="flex flex-wrap items-center gap-1">
                              {row.matchedRuleName ? (
                                <Badge tone="accent" size="xs">
                                  {row.matchedRuleName}
                                </Badge>
                              ) : (
                                <span className="text-[11px] text-ink-subtle">—</span>
                              )}
                              {row.suggestedTags.map((tag) => (
                                <Badge key={tag} tone="info" mono size="xs">
                                  #{tag}
                                </Badge>
                              ))}
                            </div>
                          </td>
                          <td className="px-3 py-2 text-right">
                            <Badge tone={row.isDuplicate ? "warning" : "positive"} size="xs">
                              {row.isDuplicate ? "Duplicate" : "New"}
                            </Badge>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </PanelBody>
      </Panel>

      {/* 2. Export Ledger & 3. Encrypted Vault Backup */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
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
          <PanelBody className="space-y-4">
            <div className="space-y-1.5">
              <FieldLabel required>Export Format</FieldLabel>
              <Tabs
                value={exportFormat}
                onValueChange={(value) => {
                  setExportFormat(value as ExportFormat);
                  setExportSummary(null);
                  setExportError(null);
                }}
              >
                <TabsList variant="segmented" aria-label="Export ledger format">
                  {EXPORT_FORMATS.map((fmt) => (
                    <TabsTrigger key={fmt} value={fmt}>
                      {EXPORT_FORMAT_META[fmt].label}
                    </TabsTrigger>
                  ))}
                </TabsList>
              </Tabs>
            </div>

            <div className="space-y-1.5">
              <FieldLabel htmlFor="export-output-path" required>
                Destination File Path
              </FieldLabel>
              <div className="flex items-center gap-2">
                <Input
                  id="export-output-path"
                  mono
                  value={exportOutputPath}
                  onChange={(event) => {
                    setExportOutputPath(event.target.value);
                    setExportError(null);
                  }}
                  placeholder={`/path/to/finnca-ledger.${exportFormat.toLowerCase()}`}
                  containerClassName="flex-1"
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
              <div className="space-y-1.5 rounded-sm border border-hairline bg-canvas p-2.5">
                <div className="flex items-center justify-between font-mono text-[11px] tabular-nums">
                  <span className="text-ink-secondary">{exportProgress?.stage}</span>
                  <span className="text-accent">{exportProgress?.percent ?? 0}%</span>
                </div>
                <div
                  role="progressbar"
                  aria-label="Export ledger progress"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={exportProgress?.percent ?? 0}
                  className="h-1.5 w-full overflow-hidden rounded-full bg-surface"
                >
                  <div
                    className="h-full rounded-full bg-accent transition-all"
                    style={{ width: `${exportProgress?.percent ?? 0}%` }}
                  />
                </div>
              </div>
            )}

            {exportSummary && (
              <div className="rounded-sm border border-positive-border bg-positive-subtle px-3 py-2 font-mono text-[11px] text-positive">
                Exported {exportSummary.entryCount} journal entry(ies) ({exportSummary.format}) →{" "}
                {exportSummary.outputPath}
              </div>
            )}

            <FieldError>{exportError}</FieldError>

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
          <PanelBody className="space-y-4">
            <div className="space-y-1.5">
              <FieldLabel htmlFor="backup-dest-path" required>
                Backup Destination (.finnca)
              </FieldLabel>
              <div className="flex items-center gap-2">
                <Input
                  id="backup-dest-path"
                  mono
                  value={backupDestPath}
                  onChange={(event) => {
                    setBackupDestPath(event.target.value);
                    setBackupError(null);
                  }}
                  placeholder="/path/to/finnca-backup.finnca"
                  containerClassName="flex-1"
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
              <div className="space-y-1.5 rounded-sm border border-hairline bg-canvas p-2.5">
                <div className="flex items-center justify-between font-mono text-[11px] tabular-nums">
                  <span className="text-ink-secondary">{backupProgress?.stage}</span>
                  <span className="text-accent">{backupProgress?.percent ?? 0}%</span>
                </div>
                <div
                  role="progressbar"
                  aria-label="Encrypted backup progress"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={backupProgress?.percent ?? 0}
                  className="h-1.5 w-full overflow-hidden rounded-full bg-surface"
                >
                  <div
                    className="h-full rounded-full bg-accent transition-all"
                    style={{ width: `${backupProgress?.percent ?? 0}%` }}
                  />
                </div>
              </div>
            )}

            {backupSummary && (
              <div className="space-y-1.5 rounded-sm border border-positive-border bg-positive-subtle p-3">
                <div className="flex items-center justify-between gap-2">
                  <Status
                    tone={backupSummary.integrityVerified ? "positive" : "warning"}
                    label={backupSummary.integrityVerified ? "INTEGRITY VERIFIED" : "CHECK WARNING"}
                  />
                  <span className="font-mono text-[11px] text-ink tabular-nums">
                    {formatByteSize(backupSummary.sizeBytes)} ({backupSummary.sizeBytes} bytes)
                  </span>
                </div>
                <p className="truncate font-mono text-[11px] text-ink-secondary">
                  {backupSummary.outputPath}
                </p>
              </div>
            )}

            <FieldError>{backupError}</FieldError>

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
          </PanelBody>
        </Panel>
      </div>
    </div>
  );
}
