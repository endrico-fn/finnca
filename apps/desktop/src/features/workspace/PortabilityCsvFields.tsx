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

export interface CsvMappingFormState {
  autoDetect: boolean;
  dateCol: string;
  descriptionCol: string;
  payeeCol: string;
  amountCol: string;
  currencyCol: string;
  hasHeader: boolean;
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
  if (state.autoDetect) {
    return { mapping: null, error: null };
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
      delimiter: null,
      dateFormat: state.dateFormat === "Auto" ? null : state.dateFormat,
      decimalSeparator: state.decimalSeparator === "Auto" ? null : state.decimalSeparator,
    },
    error: null,
  };
}

export interface PortabilityCsvFieldsProps {
  value: CsvMappingFormState;
  disabled: boolean;
  onChange: (next: CsvMappingFormState) => void;
}

export function PortabilityCsvFields({ value, disabled, onChange }: PortabilityCsvFieldsProps) {
  const updateField = <K extends keyof CsvMappingFormState>(
    key: K,
    fieldValue: CsvMappingFormState[K],
  ) => {
    onChange({
      ...value,
      autoDetect: false,
      [key]: fieldValue,
    });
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
            checked={value.autoDetect}
            onChange={(event) => onChange({ ...value, autoDetect: event.target.checked })}
            disabled={disabled}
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
            value={value.dateCol}
            onChange={(event) => updateField("dateCol", event.target.value)}
            disabled={disabled}
          />
        </div>

        <div className="space-y-1">
          <FieldLabel htmlFor="csv-desc-col">Description Col</FieldLabel>
          <Input
            id="csv-desc-col"
            inputSize="sm"
            mono
            value={value.descriptionCol}
            onChange={(event) => updateField("descriptionCol", event.target.value)}
            disabled={disabled}
          />
        </div>

        <div className="space-y-1">
          <FieldLabel htmlFor="csv-payee-col">Payee Col</FieldLabel>
          <Input
            id="csv-payee-col"
            inputSize="sm"
            mono
            value={value.payeeCol}
            onChange={(event) => updateField("payeeCol", event.target.value)}
            placeholder="Optional"
            disabled={disabled}
          />
        </div>

        <div className="space-y-1">
          <FieldLabel htmlFor="csv-amount-col">Amount Col</FieldLabel>
          <Input
            id="csv-amount-col"
            inputSize="sm"
            mono
            value={value.amountCol}
            onChange={(event) => updateField("amountCol", event.target.value)}
            disabled={disabled}
          />
        </div>

        <div className="space-y-1">
          <FieldLabel htmlFor="csv-currency-col">Currency Col</FieldLabel>
          <Input
            id="csv-currency-col"
            inputSize="sm"
            mono
            value={value.currencyCol}
            onChange={(event) => updateField("currencyCol", event.target.value)}
            placeholder="Optional"
            disabled={disabled}
          />
        </div>

        <div className="flex items-end pb-1.5">
          <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-ink-secondary">
            <input
              id="csv-has-header"
              type="checkbox"
              checked={value.hasHeader}
              onChange={(event) => updateField("hasHeader", event.target.checked)}
              disabled={disabled}
              className="h-3.5 w-3.5 rounded-xs border-hairline-strong bg-surface accent-accent"
            />
            <span>Has Header</span>
          </label>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        <div className="space-y-1">
          <FieldLabel htmlFor="csv-date-format">Date Format</FieldLabel>
          <Select
            value={value.dateFormat}
            onValueChange={(next) => updateField("dateFormat", next as CsvDateFormatOption)}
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
              updateField("decimalSeparator", next as CsvDecimalSeparatorOption)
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
