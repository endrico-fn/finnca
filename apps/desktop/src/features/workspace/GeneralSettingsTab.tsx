import { type FormEvent, useMemo } from "react";
import {
  Badge,
  Button,
  Combobox,
  type ComboboxOption,
  DateInput,
  Panel,
  PanelBody,
  PanelHeader,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui";
import type { AccountingPolicy, EntryMode, VaultSettings_Serialize } from "@/lib/bindings";
import { isValidIsoDate } from "@/lib/dates";
import { SegmentedRadioGroup, SettingRow, SettingsSaveBar } from "./SettingsPrimitives";

const MONTH_OPTIONS = [
  { value: "1", label: "January" },
  { value: "2", label: "February" },
  { value: "3", label: "March" },
  { value: "4", label: "April" },
  { value: "5", label: "May" },
  { value: "6", label: "June" },
  { value: "7", label: "July" },
  { value: "8", label: "August" },
  { value: "9", label: "September" },
  { value: "10", label: "October" },
  { value: "11", label: "November" },
  { value: "12", label: "December" },
] as const;

const DATE_FORMAT_OPTIONS = ["YYYY-MM-DD", "DD/MM/YYYY", "MM/DD/YYYY", "DD MMM YYYY"] as const;

export interface GeneralSettingsTabProps {
  draft: VaultSettings_Serialize;
  lockDateInput: string;
  currencyOptions: ComboboxOption[];
  currenciesLoading: boolean;
  isDirty: boolean;
  isSaving: boolean;
  settingsError: string | null;
  dirtySummary?: string;
  updateDraft: <K extends keyof VaultSettings_Serialize>(
    key: K,
    value: VaultSettings_Serialize[K],
  ) => void;
  onLockDateInputChange: (next: string) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => Promise<void>;
}

export function GeneralSettingsTab({
  draft,
  lockDateInput,
  currencyOptions,
  currenciesLoading,
  isDirty,
  isSaving,
  settingsError,
  dirtySummary,
  updateDraft,
  onLockDateInputChange,
  onSubmit,
}: GeneralSettingsTabProps) {
  const dateFormatOptions = useMemo(() => {
    const items: string[] = [...DATE_FORMAT_OPTIONS];
    if (!items.includes(draft.dateFormat)) {
      items.push(draft.dateFormat);
    }
    return items;
  }, [draft.dateFormat]);

  return (
    <form onSubmit={(event) => void onSubmit(event)} className="space-y-[var(--space-section-gap)]">
      <Panel>
        <PanelHeader
          title="Accounting & Multi-Currency Reporting"
          description="Governs base reporting currency, fiscal calendar, and ledger immutability."
          actions={
            <Badge tone="accent" mono>
              {draft.baseCurrency}
            </Badge>
          }
        />
        <PanelBody className="divide-y divide-hairline">
          <SettingRow
            htmlFor="settings-base-currency"
            label="Primary Reporting Currency"
            description="Default base currency used in statusline telemetry and multi-currency consolidation."
          >
            <Combobox
              id="settings-base-currency"
              ariaLabel="Primary Reporting Currency"
              options={currencyOptions}
              value={draft.baseCurrency}
              onValueChange={(value) => updateDraft("baseCurrency", value)}
              placeholder="Select reporting currency..."
              searchPlaceholder="Filter currency code or name..."
              disabled={isSaving || currenciesLoading}
            />
          </SettingRow>

          <SettingRow
            htmlFor="settings-fiscal-month"
            label="Fiscal Year Start Month"
            description="Starting calendar month for annual financial summaries."
          >
            <Select
              value={String(draft.fiscalYearStartMonth)}
              onValueChange={(value) => updateDraft("fiscalYearStartMonth", Number(value))}
              disabled={isSaving}
            >
              <SelectTrigger id="settings-fiscal-month" aria-label="Fiscal Year Start Month">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {MONTH_OPTIONS.map((month) => (
                  <SelectItem key={month.value} value={month.value}>
                    {month.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </SettingRow>

          <SettingRow
            htmlFor="settings-date-format"
            label="Date Display Format"
            description="Pattern applied when rendering transaction and statement dates."
          >
            <Select
              value={draft.dateFormat}
              onValueChange={(value) => updateDraft("dateFormat", value)}
              disabled={isSaving}
            >
              <SelectTrigger id="settings-date-format" aria-label="Date Display Format">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {dateFormatOptions.map((pattern) => (
                  <SelectItem key={pattern} value={pattern}>
                    {pattern}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </SettingRow>

          <SettingRow
            label="Default Entry Mode"
            description="Preferred composer layout when recording new double-entry transactions."
          >
            <SegmentedRadioGroup<EntryMode>
              ariaLabel="Default Entry Mode"
              value={draft.defaultEntryMode}
              onChange={(value) => updateDraft("defaultEntryMode", value)}
              disabled={isSaving}
              options={[
                { value: "Quick", label: "Quick Entry", hint: "Two-line transfer" },
                { value: "Split", label: "Split Journal", hint: "Multi-posting grid" },
              ]}
            />
          </SettingRow>

          <SettingRow
            label="Accounting Policy"
            description="Posted entries always use storno reversals; Flexible Personal allows undoing reconciliations while Strict Audit locks them permanently."
          >
            <SegmentedRadioGroup<AccountingPolicy>
              ariaLabel="Accounting Policy"
              value={draft.accountingPolicy}
              onChange={(value) => updateDraft("accountingPolicy", value)}
              disabled={isSaving}
              options={[
                {
                  value: "FlexiblePersonal",
                  label: "Flexible Personal",
                  hint: "Reconcile undo allowed",
                },
                {
                  value: "StrictAudit",
                  label: "Strict Audit",
                  hint: "Permanent audit locks",
                },
              ]}
            />
          </SettingRow>

          <SettingRow
            htmlFor="settings-lock-before-date"
            label="Closed-Period Cutoff Date"
            description="Optional YYYY-MM-DD date prior to which postings and edits are locked across all policies."
          >
            <div className="flex items-center gap-2">
              <DateInput
                id="settings-lock-before-date"
                value={lockDateInput}
                onValueChange={onLockDateInputChange}
                placeholder="YYYY-MM-DD (optional)"
                containerClassName="flex-1"
                invalid={lockDateInput.trim().length > 0 && !isValidIsoDate(lockDateInput.trim())}
                disabled={isSaving}
              />
              {lockDateInput.length > 0 && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    onLockDateInputChange("");
                    updateDraft("lockBeforeDate", null);
                  }}
                >
                  Clear
                </Button>
              )}
            </div>
          </SettingRow>
        </PanelBody>
      </Panel>

      <SettingsSaveBar
        isDirty={isDirty}
        isSaving={isSaving}
        error={settingsError}
        dirtySummary={dirtySummary}
      />
    </form>
  );
}
