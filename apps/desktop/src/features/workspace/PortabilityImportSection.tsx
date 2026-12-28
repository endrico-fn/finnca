import { Channel } from "@tauri-apps/api/core";
import { Eye, FolderOpen, Play, Upload } from "lucide-react";
import { useEffect, useState } from "react";
import {
  AccountPathPicker,
  Button,
  FieldError,
  FieldLabel,
  Input,
  Panel,
  PanelBody,
  PanelHeader,
  SegmentedControl,
} from "@/components/ui";
import { ACCOUNTS_QUERY_KEY, RECONCILIATION_QUERY_KEY } from "@/features/accounts/queryKeys";
import { LEDGER_QUERY_KEY, TAGS_QUERY_KEY } from "@/features/ledger/queryKeys";
import { PLANNING_QUERY_KEY } from "@/features/planning/queryKeys";
import { useCurrencyMap, useVaultAccounts } from "@/hooks/useVaultQueries";
import {
  commands,
  type ImportFormat,
  type ImportPreviewResult_Serialize,
  type ImportProgress,
  type ImportSummary,
} from "@/lib/bindings";
import { formatFinncaError } from "@/lib/format";
import { queryClient } from "@/lib/queryClient";
import { REPORTS_QUERY_KEY } from "@/lib/queryKeys";
import { useUiStore } from "@/stores/uiStore";
import {
  type CsvMappingFormState,
  DEFAULT_CSV_MAPPING_STATE,
  PortabilityCsvFields,
  resolveCsvColumnMapping,
} from "./PortabilityCsvFields";
import { PortabilityImportResultPanels } from "./PortabilityImportResultPanels";
import { PortabilityPreviewTable } from "./PortabilityPreviewTable";

const IMPORT_FORMAT_META: Record<ImportFormat, { label: string; extensions: string[] }> = {
  Csv: { label: "CSV", extensions: ["csv", "tsv", "txt"] },
  Ofx: { label: "OFX / QFX", extensions: ["ofx", "qfx"] },
  Beancount: { label: "Beancount", extensions: ["beancount", "bean", "txt"] },
};

const IMPORT_FORMATS: readonly ImportFormat[] = ["Csv", "Ofx", "Beancount"];

export function PortabilityImportSection() {
  const privacyMode = useUiStore((state) => state.privacyMode);
  const pushToast = useUiStore((state) => state.pushToast);

  const [importFormat, setImportFormat] = useState<ImportFormat>("Csv");
  const [importFilePath, setImportFilePath] = useState("");
  const [sourceAccountId, setSourceAccountId] = useState("");
  const [fallbackExpenseAccountId, setFallbackExpenseAccountId] = useState("");
  const [fallbackIncomeAccountId, setFallbackIncomeAccountId] = useState("");

  const [csvMapping, setCsvMapping] = useState<CsvMappingFormState>(DEFAULT_CSV_MAPPING_STATE);
  const [detectedCsvHeaders, setDetectedCsvHeaders] = useState<string[]>([]);

  const [skipDuplicates, setSkipDuplicates] = useState(true);
  const [applyRules, setApplyRules] = useState(true);
  const [previewResult, setPreviewResult] = useState<ImportPreviewResult_Serialize | null>(null);
  const [importProgress, setImportProgress] = useState<ImportProgress | null>(null);
  const [importSummary, setImportSummary] = useState<ImportSummary | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [isPreviewing, setIsPreviewing] = useState(false);
  const [isImporting, setIsImporting] = useState(false);

  const accountsQuery = useVaultAccounts();
  const accounts = accountsQuery.data ?? [];
  const currencyByCode = useCurrencyMap();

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

  const isBeancount = importFormat === "Beancount";

  const buildCsvMapping = () => {
    if (importFormat !== "Csv") {
      return { mapping: null, error: null };
    }
    return resolveCsvColumnMapping(csvMapping);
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
        setDetectedCsvHeaders([]);
        setImportSummary(null);
      }
    } catch {
      setImportError("Native file dialog unavailable. Please retry selecting the source file.");
    }
  };

  const handlePreviewImport = async () => {
    const trimmedPath = importFilePath.trim();
    if (trimmedPath.length === 0) {
      setImportError("Select an import file using Browse...");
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
        sourceAccountId: isBeancount ? null : sourceAccountId || null,
        csvMapping: mapping,
      });

      if (result.status === "error") {
        setImportError(formatFinncaError(result.error));
        return;
      }
      setPreviewResult(result.data);
      if (importFormat === "Csv") {
        setDetectedCsvHeaders(result.data.headers);
      }
    } catch (error) {
      setImportError(error instanceof Error ? error.message : "Failed to preview import file.");
    } finally {
      setIsPreviewing(false);
    }
  };

  const handleRunImport = async () => {
    const trimmedPath = importFilePath.trim();
    if (trimmedPath.length === 0) {
      setImportError("Select an import file using Browse...");
      return;
    }
    if (!isBeancount) {
      if (!sourceAccountId) {
        setImportError("Select a Source Account for imported cash flows.");
        return;
      }
      if (!fallbackExpenseAccountId || !fallbackIncomeAccountId) {
        setImportError("Select both Fallback Expense and Fallback Income accounts.");
        return;
      }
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
          sourceAccountId: isBeancount ? "" : sourceAccountId,
          fallbackExpenseAccountId: isBeancount ? "" : fallbackExpenseAccountId,
          fallbackIncomeAccountId: isBeancount ? "" : fallbackIncomeAccountId,
          csvMapping: mapping,
          skipDuplicates,
          applyRules,
        },
        progressChannel,
      );

      if (result.status === "error") {
        setImportProgress(null);
        setImportError(formatFinncaError(result.error));
        return;
      }

      setImportSummary(result.data);
      setImportProgress(null);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: LEDGER_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: ACCOUNTS_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: RECONCILIATION_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: TAGS_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: PLANNING_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: REPORTS_QUERY_KEY }),
      ]);

      pushToast({
        tone: "positive",
        title: "Import complete",
        description: `Imported ${result.data.imported} entry(ies), skipped ${result.data.skippedDuplicates} duplicate(s).`,
      });
    } catch (error) {
      setImportProgress(null);
      setImportError(error instanceof Error ? error.message : "Failed to execute import.");
    } finally {
      setIsImporting(false);
    }
  };

  return (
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
          <SegmentedControl
            ariaLabel="Import file format"
            value={importFormat}
            onValueChange={(value) => {
              setImportFormat(value);
              setPreviewResult(null);
              setDetectedCsvHeaders([]);
              setImportSummary(null);
              setImportError(null);
            }}
            options={IMPORT_FORMATS.map((fmt) => ({
              value: fmt,
              label: IMPORT_FORMAT_META[fmt].label,
            }))}
          />
        }
      />
      <PanelBody className="space-y-[var(--space-section-gap)]">
        <div className="space-y-1.5">
          <FieldLabel htmlFor="import-file-path" required>
            Source File Path
          </FieldLabel>
          <div className="flex items-center gap-2">
            <Input
              id="import-file-path"
              mono
              readOnly
              value={importFilePath}
              onClick={() => {
                if (!isPreviewing && !isImporting) {
                  void handleBrowseImportFile();
                }
              }}
              placeholder={
                importFormat === "Csv"
                  ? "Click Browse... to select a .csv or .tsv file"
                  : importFormat === "Ofx"
                    ? "Click Browse... to select an .ofx or .qfx file"
                    : "Click Browse... to select a .beancount file"
              }
              containerClassName="flex-1"
              className="cursor-pointer"
              invalid={Boolean(importError)}
              aria-describedby={importError ? "import-error" : undefined}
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

        {isBeancount ? (
          <p className="rounded-xs border border-hairline bg-canvas/70 px-3 py-2 text-label text-ink-secondary">
            Beancount journals are self-contained double-entry ledgers. Accounts referenced in
            directives and postings are matched or created automatically—no source or fallback
            accounts are required.
          </p>
        ) : (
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
                  setPreviewResult(null);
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
        )}

        {importFormat === "Csv" && (
          <PortabilityCsvFields
            value={csvMapping}
            disabled={isPreviewing || isImporting}
            previewHeaders={detectedCsvHeaders}
            onChange={(nextMapping) => {
              if (
                nextMapping.delimiter !== csvMapping.delimiter ||
                nextMapping.hasHeader !== csvMapping.hasHeader
              ) {
                setDetectedCsvHeaders([]);
              }
              setCsvMapping(nextMapping);
              setPreviewResult(null);
            }}
          />
        )}

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-4">
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-ink-secondary">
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

            <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-ink-secondary">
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

        <FieldError id="import-error">{importError}</FieldError>

        <PortabilityImportResultPanels
          isImporting={isImporting}
          importProgress={importProgress}
          importSummary={importSummary}
        />

        {previewResult && (
          <PortabilityPreviewTable
            previewResult={previewResult}
            currencyByCode={currencyByCode}
            privacyMode={privacyMode}
          />
        )}
      </PanelBody>
    </Panel>
  );
}
