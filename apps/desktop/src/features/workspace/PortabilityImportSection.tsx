import { useQuery } from "@tanstack/react-query";
import { Channel } from "@tauri-apps/api/core";
import { Eye, FolderOpen, Play, Upload } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import {
  AccountPathPicker,
  Badge,
  Button,
  FieldError,
  FieldLabel,
  Input,
  Panel,
  PanelBody,
  PanelHeader,
  Tabs,
  TabsList,
  TabsTrigger,
} from "@/components/ui";
import { ACCOUNTS_QUERY_KEY, accountListQueryKey } from "@/features/accounts/queryKeys";
import { LEDGER_QUERY_KEY, TAGS_QUERY_KEY } from "@/features/ledger/queryKeys";
import { PLANNING_QUERY_KEY } from "@/features/planning/queryKeys";
import {
  type CurrencyDef,
  commands,
  type ImportFormat,
  type ImportPreviewResult_Serialize,
  type ImportProgress,
  type ImportSummary,
} from "@/lib/bindings";
import { currenciesCatalogQueryKey, fetchCurrenciesFromIpc } from "@/lib/currencies";
import { formatFinncaError } from "@/lib/format";
import { queryClient } from "@/lib/queryClient";
import { REPORTS_QUERY_KEY } from "@/lib/queryKeys";
import { useSessionStore } from "@/stores/sessionStore";
import { useUiStore } from "@/stores/uiStore";
import {
  type CsvMappingFormState,
  DEFAULT_CSV_MAPPING_STATE,
  PortabilityCsvFields,
  resolveCsvColumnMapping,
} from "./PortabilityCsvFields";
import { PortabilityPreviewTable } from "./PortabilityPreviewTable";

const IMPORT_FORMAT_META: Record<ImportFormat, { label: string; extensions: string[] }> = {
  Csv: { label: "CSV", extensions: ["csv", "tsv", "txt"] },
  Ofx: { label: "OFX / QFX", extensions: ["ofx", "qfx"] },
  Beancount: { label: "Beancount", extensions: ["beancount", "bean", "txt"] },
};

const IMPORT_FORMATS: readonly ImportFormat[] = ["Csv", "Ofx", "Beancount"];

export function PortabilityImportSection() {
  const session = useSessionStore((state) => state.session);
  const privacyMode = useUiStore((state) => state.privacyMode);
  const pushToast = useUiStore((state) => state.pushToast);
  const vaultId = session?.vaultId;

  const [importFormat, setImportFormat] = useState<ImportFormat>("Csv");
  const [importFilePath, setImportFilePath] = useState("");
  const [sourceAccountId, setSourceAccountId] = useState("");
  const [fallbackExpenseAccountId, setFallbackExpenseAccountId] = useState("");
  const [fallbackIncomeAccountId, setFallbackIncomeAccountId] = useState("");

  const [csvMapping, setCsvMapping] = useState<CsvMappingFormState>(DEFAULT_CSV_MAPPING_STATE);

  const [skipDuplicates, setSkipDuplicates] = useState(true);
  const [applyRules, setApplyRules] = useState(true);
  const [previewResult, setPreviewResult] = useState<ImportPreviewResult_Serialize | null>(null);
  const [importProgress, setImportProgress] = useState<ImportProgress | null>(null);
  const [importSummary, setImportSummary] = useState<ImportSummary | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [isPreviewing, setIsPreviewing] = useState(false);
  const [isImporting, setIsImporting] = useState(false);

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
        setImportProgress(null);
        setImportError(formatFinncaError(result.error));
        return;
      }

      setImportSummary(result.data);
      setImportProgress(null);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: LEDGER_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: ACCOUNTS_QUERY_KEY }),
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
      <PanelBody className="space-y-[var(--space-section-gap)]">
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
          <PortabilityCsvFields
            value={csvMapping}
            disabled={isPreviewing || isImporting}
            onChange={setCsvMapping}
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

        <FieldError>{importError}</FieldError>

        {(isImporting || importProgress) && (
          <div className="space-y-1.5 rounded-xs border border-hairline bg-canvas p-3">
            <div className="flex items-center justify-between font-mono text-label tabular-nums">
              <span className="text-ink-secondary">
                Streaming import: {importProgress?.processed ?? 0} / {importProgress?.total ?? 0}{" "}
                rows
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
                className="h-full rounded-none bg-accent transition-all"
                style={{ width: `${importPercent}%` }}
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
