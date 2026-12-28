import { Save, Send } from "lucide-react";
import { Button, DateInput, FieldError, FieldLabel, Input, TagInput } from "@/components/ui";
import type {
  AccountListItem,
  CurrencyDef,
  LedgerEntryDetail_Serialize,
  TagItem,
} from "@/lib/bindings";
import { PayeeAutocompleteInput } from "./PayeeAutocompleteInput";
import { type SplitDraftLine, SplitLinesGrid } from "./SplitLinesGrid";
import { type SplitDraftSeed, useSplitJournalForm } from "./useSplitJournalForm";

export type { SplitDraftLine, SplitDraftSeed };

export interface SplitJournalComposerProps {
  accounts: readonly AccountListItem[];
  currencies: readonly CurrencyDef[];
  currencyByCode: ReadonlyMap<string, CurrencyDef>;
  tags: readonly TagItem[];
  baseCurrency: string;
  editingEntry?: LedgerEntryDetail_Serialize | null;
  initialDraft?: SplitDraftSeed | null;
  onDraftConsumed?: () => void;
  onSaved?: (entry: LedgerEntryDetail_Serialize) => void;
  onCancelEdit?: () => void;
}

export function SplitJournalComposer({
  accounts,
  currencies,
  currencyByCode,
  tags: tagSuggestions,
  baseCurrency,
  editingEntry = null,
  initialDraft = null,
  onDraftConsumed,
  onSaved,
  onCancelEdit,
}: SplitJournalComposerProps) {
  const {
    entryDate,
    setEntryDate,
    payee,
    setPayee,
    description,
    setDescription,
    referenceNo,
    setReferenceNo,
    entryTags,
    setEntryTags,
    lines,
    formError,
    setFormError,
    submittingMode,
    isSubmitting,
    isEditing,
    pickerAccounts,
    accountsById,
    currencyOptions,
    deltasResult,
    canSubmit,
    updateLine,
    handleAddLine,
    handleRemoveLine,
    submitSplit,
    handleSubmit,
    handleFormKeyDown,
  } = useSplitJournalForm({
    accounts,
    currencies,
    currencyByCode,
    baseCurrency,
    editingEntry,
    initialDraft,
    onDraftConsumed,
    onSaved,
  });

  return (
    <form
      onSubmit={handleSubmit}
      onKeyDown={handleFormKeyDown}
      noValidate
      aria-describedby={formError ? "split-journal-form-error" : undefined}
      className="space-y-3"
    >
      <div className="space-y-2.5">
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-[138px_1fr_1.35fr]">
          <div className="space-y-1">
            <FieldLabel htmlFor="split-entry-date" required>
              Date
            </FieldLabel>
            <DateInput
              id="split-entry-date"
              inputSize="sm"
              value={entryDate}
              onValueChange={(nextDate) => {
                setEntryDate(nextDate);
                setFormError(null);
              }}
              placeholder="YYYY-MM-DD"
              disabled={isSubmitting}
              containerClassName="w-full"
            />
          </div>

          <div className="space-y-1">
            <FieldLabel htmlFor="split-entry-payee">Payee</FieldLabel>
            <PayeeAutocompleteInput
              id="split-entry-payee"
              inputSize="sm"
              value={payee}
              onValueChange={(nextValue) => {
                setPayee(nextValue);
                setFormError(null);
              }}
              placeholder="Counterparty"
              disabled={isSubmitting}
            />
          </div>

          <div className="space-y-1">
            <FieldLabel htmlFor="split-entry-description">Description</FieldLabel>
            <Input
              id="split-entry-description"
              inputSize="sm"
              value={description}
              onChange={(event) => {
                setDescription(event.target.value);
                setFormError(null);
              }}
              placeholder="Journal entry description"
              disabled={isSubmitting}
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-[180px_1fr]">
          <div className="space-y-1">
            <FieldLabel htmlFor="split-entry-reference">Reference #</FieldLabel>
            <Input
              id="split-entry-reference"
              inputSize="sm"
              mono
              value={referenceNo}
              onChange={(event) => {
                setReferenceNo(event.target.value);
                setFormError(null);
              }}
              placeholder="INV-2026-01"
              disabled={isSubmitting}
            />
          </div>

          <div className="space-y-1">
            <FieldLabel htmlFor="split-entry-tags">Tags</FieldLabel>
            <TagInput
              id="split-entry-tags"
              ariaLabel="Split entry tags"
              value={entryTags}
              onChange={setEntryTags}
              suggestions={tagSuggestions}
              disabled={isSubmitting}
            />
          </div>
        </div>
      </div>

      <SplitLinesGrid
        lines={lines}
        pickerAccounts={pickerAccounts}
        accountsById={accountsById}
        currencyOptions={currencyOptions}
        deltasResult={deltasResult}
        isSubmitting={isSubmitting}
        onUpdateLine={updateLine}
        onAddLine={handleAddLine}
        onRemoveLine={handleRemoveLine}
        footerActions={
          isEditing ? (
            <>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={onCancelEdit}
                disabled={isSubmitting}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                variant="primary"
                size="sm"
                leftIcon={<Save className="h-3.5 w-3.5" />}
                disabled={!canSubmit}
                loading={submittingMode === "post"}
              >
                Save Changes
              </Button>
            </>
          ) : (
            <>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                leftIcon={<Save className="h-3.5 w-3.5" />}
                disabled={!canSubmit}
                loading={submittingMode === "draft"}
                onClick={() => void submitSplit(true)}
              >
                Save Draft
              </Button>
              <Button
                type="submit"
                variant="primary"
                size="sm"
                leftIcon={<Send className="h-3.5 w-3.5" />}
                disabled={!canSubmit}
                loading={submittingMode === "post"}
              >
                Post Entry
              </Button>
            </>
          )
        }
      />

      <FieldError id="split-journal-form-error">{formError}</FieldError>
    </form>
  );
}
