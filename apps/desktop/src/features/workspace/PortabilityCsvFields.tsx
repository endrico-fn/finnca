import {
  FieldLabel,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui";
import type { CsvColumnMapping_Serialize } from "@/lib/bindings";

export type CsvDateFormatOption = "Auto" | "YYYY-MM-DD" | "MM/DD/YYYY" | "DD/MM/YYYY";
export type CsvDecimalSeparatorOption = "Auto" | "." | ",";
export type CsvDelimiterOption = "Auto" | "," | ";" | "\\t" | "|";

export interface CsvMappingFormState {
  autoDetect: boolean;
  dateCol: string;
  descriptionCol: string;
  payeeCol: string;
  amountCol: string;
  currencyCol: string;
  hasHeader: boolean;
  delimiter: CsvDelimiterOption;
  dateFormat: CsvDateFormatOption;
  decimalSeparator: CsvDecimalSeparatorOption;
}

export const DEFAULT_CSV_MAPPING_STATE: CsvMappingFormState = {
  autoDetect: true,
  dateCol: "0",
  descriptionCol: "1",
  payeeCol: "",
  amountCol: "2",
  currencyCol: "",
  hasHeader: true,
  delimiter: "Auto",
  dateFormat: "Auto",
  decimalSeparator: "Auto",
};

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

export function resolveCsvColumnMapping(state: CsvMappingFormState): {
  mapping: CsvColumnMapping_Serialize | null;
  error: string | null;
} {
  const delimiter = state.delimiter === "Auto" ? null : state.delimiter;
  const dateFormat = state.dateFormat === "Auto" ? null : state.dateFormat;
  const decimalSeparator = state.decimalSeparator === "Auto" ? null : state.decimalSeparator;

  if (state.autoDetect) {
    const hasExplicitOptions =
      !state.hasHeader || delimiter !== null || dateFormat !== null || decimalSeparator !== null;
    if (!hasExplicitOptions) {
      return { mapping: null, error: null };
    }
    return {
      mapping: {
        dateCol: 0,
        descriptionCol: 1,
        payeeCol: null,
        amountCol: 2,
        currencyCol: null,
        hasHeader: state.hasHeader,
        delimiter,
        dateFormat,
        decimalSeparator,
        autoDetectColumns: true,
      },
      error: null,
    };
  }

  const dateCol = parseRequiredCol(state.dateCol);
  const descriptionCol = parseRequiredCol(state.descriptionCol);
  const amountCol = parseRequiredCol(state.amountCol);
  const payeeParsed = parseOptionalCol(state.payeeCol);
  const currencyParsed = parseOptionalCol(state.currencyCol);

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
      hasHeader: state.hasHeader,
      delimiter,
      dateFormat,
      decimalSeparator,
      autoDetectColumns: false,
    },
    error: null,
  };
}

export interface PortabilityCsvFieldsProps {
  value: CsvMappingFormState;
  disabled: boolean;
  previewHeaders?: readonly string[];
  onChange: (next: CsvMappingFormState) => void;
}

export function PortabilityCsvFields({
  value,
  disabled,
  previewHeaders,
  onChange,
}: PortabilityCsvFieldsProps) {
  const updateColumnField = <
    K extends "dateCol" | "descriptionCol" | "payeeCol" | "amountCol" | "currencyCol",
  >(
    key: K,
    fieldValue: CsvMappingFormState[K],
  ) => {
    onChange({
      ...value,
      autoDetect: false,
      [key]: fieldValue,
    });
  };

  const updateParseOption = <
    K extends "hasHeader" | "delimiter" | "dateFormat" | "decimalSeparator",
  >(
    key: K,
    fieldValue: CsvMappingFormState[K],
  ) => {
    onChange({
      ...value,
      [key]: fieldValue,
      ...(key === "hasHeader" && fieldValue === false ? { autoDetect: false } : {}),
    });
  };

  const headerOptions =
    value.hasHeader && previewHeaders && previewHeaders.length > 0
      ? previewHeaders.map((header, colIndex) => ({
          index: String(colIndex),
          label: `${colIndex}: ${header || "(empty)"}`,
          id: `col-${colIndex}-${header}`,
        }))
      : null;

  const renderColumnSelector = ({
    id,
    label,
    fieldKey,
    optional = false,
  }: {
    id: string;
    label: string;
    fieldKey: "dateCol" | "descriptionCol" | "payeeCol" | "amountCol" | "currencyCol";
    optional?: boolean;
  }) => {
    const currentValue = value[fieldKey];
    if (headerOptions) {
      const selectValue =
        optional && currentValue.trim().length === 0 ? "__none__" : currentValue.trim();
      const hasMatchingOption =
        selectValue === "__none__" || headerOptions.some((opt) => opt.index === selectValue);
      return (
        <div className="space-y-1">
          <FieldLabel htmlFor={id}>{label}</FieldLabel>
          <Select
            value={
              hasMatchingOption ? selectValue : optional ? "__none__" : headerOptions[0]?.index
            }
            onValueChange={(next) => updateColumnField(fieldKey, next === "__none__" ? "" : next)}
            disabled={disabled}
          >
            <SelectTrigger id={id} aria-label={label}>
              <SelectValue placeholder={optional ? "Optional" : "Select column"} />
            </SelectTrigger>
            <SelectContent>
              {optional && <SelectItem value="__none__">None (optional)</SelectItem>}
              {headerOptions.map((opt) => (
                <SelectItem key={opt.id} value={opt.index}>
                  {opt.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      );
    }

    return (
      <div className="space-y-1">
        <FieldLabel htmlFor={id}>{label}</FieldLabel>
        <Input
          id={id}
          inputSize="sm"
          mono
          value={currentValue}
          onChange={(event) => updateColumnField(fieldKey, event.target.value)}
          placeholder={optional ? "Optional" : undefined}
          disabled={disabled}
        />
      </div>
    );
  };

  return (
    <div className="space-y-3 rounded-xs border border-hairline bg-canvas/70 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-mono text-caption font-medium uppercase tracking-wider text-ink-muted">
          CSV Column Mapping (0-indexed)
        </span>
        <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-ink-secondary">
          <input
            id="csv-auto-detect"
            type="checkbox"
            checked={value.hasHeader && value.autoDetect}
            onChange={(event) => onChange({ ...value, autoDetect: event.target.checked })}
            disabled={disabled || !value.hasHeader}
            className="h-3.5 w-3.5 rounded-xs border-hairline-strong bg-surface accent-accent"
          />
          <span>Auto-detect from CSV headers</span>
        </label>
      </div>

      {headerOptions && (
        <div className="flex flex-wrap items-center gap-1.5 rounded-xs border border-hairline bg-surface/60 px-2.5 py-1.5 font-mono text-caption text-ink-muted">
          <span className="uppercase tracking-wider text-ink-subtle">Headers:</span>
          {headerOptions.map((item) => (
            <span
              key={item.id}
              className="rounded-xs border border-hairline bg-canvas px-1.5 py-0.5 text-ink-secondary"
            >
              {item.label}
            </span>
          ))}
        </div>
      )}

      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
        {renderColumnSelector({ id: "csv-date-col", label: "Date Col", fieldKey: "dateCol" })}
        {renderColumnSelector({
          id: "csv-desc-col",
          label: "Description Col",
          fieldKey: "descriptionCol",
        })}
        {renderColumnSelector({
          id: "csv-payee-col",
          label: "Payee Col",
          fieldKey: "payeeCol",
          optional: true,
        })}
        {renderColumnSelector({ id: "csv-amount-col", label: "Amount Col", fieldKey: "amountCol" })}
        {renderColumnSelector({
          id: "csv-currency-col",
          label: "Currency Col",
          fieldKey: "currencyCol",
          optional: true,
        })}

        <div className="flex items-end pb-1.5">
          <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-ink-secondary">
            <input
              id="csv-has-header"
              type="checkbox"
              checked={value.hasHeader}
              onChange={(event) => updateParseOption("hasHeader", event.target.checked)}
              disabled={disabled}
              className="h-3.5 w-3.5 rounded-xs border-hairline-strong bg-surface accent-accent"
            />
            <span>Has Header</span>
          </label>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
        <div className="space-y-1">
          <FieldLabel htmlFor="csv-delimiter">Delimiter</FieldLabel>
          <Select
            value={value.delimiter}
            onValueChange={(next) => updateParseOption("delimiter", next as CsvDelimiterOption)}
            disabled={disabled}
          >
            <SelectTrigger id="csv-delimiter" aria-label="CSV delimiter">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="Auto">Auto (comma / .tsv tab)</SelectItem>
              <SelectItem value=",">Comma (,)</SelectItem>
              <SelectItem value=";">Semicolon (;)</SelectItem>
              <SelectItem value="\\t">Tab (\t)</SelectItem>
              <SelectItem value="|">Pipe (|)</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-1">
          <FieldLabel htmlFor="csv-date-format">Date Format</FieldLabel>
          <Select
            value={value.dateFormat}
            onValueChange={(next) => updateParseOption("dateFormat", next as CsvDateFormatOption)}
            disabled={disabled}
          >
            <SelectTrigger id="csv-date-format" aria-label="CSV date format">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="Auto">Auto-detect</SelectItem>
              <SelectItem value="YYYY-MM-DD">ISO (YYYY-MM-DD)</SelectItem>
              <SelectItem value="MM/DD/YYYY">US (MM/DD/YYYY)</SelectItem>
              <SelectItem value="DD/MM/YYYY">EU / ID (DD/MM/YYYY)</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-1">
          <FieldLabel htmlFor="csv-decimal-separator">Decimal Separator</FieldLabel>
          <Select
            value={value.decimalSeparator}
            onValueChange={(next) =>
              updateParseOption("decimalSeparator", next as CsvDecimalSeparatorOption)
            }
            disabled={disabled}
          >
            <SelectTrigger id="csv-decimal-separator" aria-label="CSV decimal separator">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="Auto">Auto-detect</SelectItem>
              <SelectItem value=".">Dot (1,234.56)</SelectItem>
              <SelectItem value=",">Comma (1.234,56)</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>
    </div>
  );
}
