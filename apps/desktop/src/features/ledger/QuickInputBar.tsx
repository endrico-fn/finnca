import { Save, Send } from "lucide-react";
import { useMemo, useRef } from "react";
import {
  AccountPathPicker,
  Badge,
  Button,
  Combobox,
  DateInput,
  FieldError,
  FieldLabel,
  Input,
  SegmentedControl,
  TagInput,
} from "@/components/ui";
import type {
  AccountListItem,
  CurrencyDef,
  LedgerEntryDetail_Serialize,
  QuickEntryKind,
  TagItem,
} from "@/lib/bindings";
import { toCurrencyComboboxOptions } from "@/lib/currencies";
import { formatShortcutChord } from "@/lib/platform";
import { PayeeAutocompleteInput } from "./PayeeAutocompleteInput";
import { QuickFxFields } from "./QuickFxFields";
import { QUICK_ENTRY_KIND_ACCOUNT_TYPES, useQuickEntryForm } from "./useQuickEntryForm";

export { QUICK_ENTRY_KIND_ACCOUNT_TYPES };

export interface QuickDraftSeed {
  nonce: number;
  kind: QuickEntryKind;
  entryDate: string;
  payee: string;
  description: string;
  fromAccountId: string;
  toAccountId: string;
  amountExpression: string;
  currencyCode: string | null;
  targetAmountExpression: string;
  fxRateDecimal: string;
  tags: string[];
}

export interface QuickInputBarProps {
  accounts: readonly AccountListItem[];
  currencies: readonly CurrencyDef[];
  currencyByCode: ReadonlyMap<string, CurrencyDef>;
  tags: readonly TagItem[];
  baseCurrency: string;
  focusNonce?: number;
  initialDraft?: QuickDraftSeed | null;
  onDraftConsumed?: () => void;
  onSaved?: (entry: LedgerEntryDetail_Serialize) => void;
}

export function QuickInputBar({
  accounts,
  currencies,
  currencyByCode,
  tags: tagSuggestions,
  baseCurrency,
  focusNonce = 0,
  initialDraft = null,
  onDraftConsumed,
  onSaved,
}: QuickInputBarProps) {
  const payeeInputRef = useRef<HTMLInputElement>(null);
  const currencyOptions = useMemo(() => toCurrencyComboboxOptions(currencies), [currencies]);

  const form = useQuickEntryForm({
    accounts,
    currencyByCode,
    baseCurrency,
    focusNonce,
    initialDraft,
    payeeInputRef,
    onDraftConsumed,
    onSaved,
  });

  const kindTypes = QUICK_ENTRY_KIND_ACCOUNT_TYPES[form.kind];

  const kindTabs = (
    <SegmentedControl
      ariaLabel="Quick entry kind"
      value={form.kind}
      onValueChange={form.handleKindChange}
      options={[
        { value: "Expense", label: "Expense" },
        { value: "Income", label: "Income" },
        { value: "Transfer", label: "Transfer" },
      ]}
    />
  );

  const dateField = (
    <div className="space-y-1">
      <FieldLabel htmlFor="quick-entry-date" required>
        Date
      </FieldLabel>
      <DateInput
        id="quick-entry-date"
        inputSize="sm"
        value={form.entryDate}
        onValueChange={(nextDate) => {
          form.setEntryDate(nextDate);
          form.setFormError(null);
        }}
        placeholder="YYYY-MM-DD"
        disabled={form.isSubmitting}
        containerClassName="w-full"
      />
    </div>
  );

  const payeeField = (
    <div className="space-y-1">
      <FieldLabel htmlFor="quick-entry-payee">Payee</FieldLabel>
      <PayeeAutocompleteInput
        ref={payeeInputRef}
        id="quick-entry-payee"
        inputSize="sm"
        value={form.payee}
        onValueChange={(nextValue) => {
          form.setPayee(nextValue);
          form.setFormError(null);
        }}
        placeholder="Merchant or counterparty"
        disabled={form.isSubmitting}
      />
    </div>
  );

  const descriptionField = (
    <div className="space-y-1">
      <FieldLabel htmlFor="quick-entry-description">Description</FieldLabel>
      <Input
        id="quick-entry-description"
        inputSize="sm"
        value={form.description}
        onChange={(event) => {
          form.setDescription(event.target.value);
          form.setFormError(null);
        }}
        placeholder="Memo or purpose"
        disabled={form.isSubmitting}
      />
    </div>
  );

  const fromAccountField = (
    <div className="space-y-1">
      <FieldLabel htmlFor="quick-entry-from" required>
        From
      </FieldLabel>
      <AccountPathPicker
        id="quick-entry-from"
        ariaLabel="From account"
        accounts={accounts}
        value={form.fromAccountId}
        onValueChange={(nextId) => {
          form.setFromAccountId(nextId);
          const nextAcc = form.accountsById.get(nextId);
          if (nextAcc?.currencyCode) {
            form.setCurrencyOverride(null);
          }
          form.setFormError(null);
        }}
        allowedTypes={kindTypes.from}
        excludeAccountIds={form.toAccountId ? [form.toAccountId] : undefined}
        placeholder="Select source account..."
        disabled={form.isSubmitting}
        className="h-7 text-xs"
      />
    </div>
  );

  const toAccountField = (
    <div className="space-y-1">
      <FieldLabel htmlFor="quick-entry-to" required>
        To
      </FieldLabel>
      <AccountPathPicker
        id="quick-entry-to"
        ariaLabel="To account"
        accounts={accounts}
        value={form.toAccountId}
        onValueChange={(nextId) => {
          form.setToAccountId(nextId);
          form.setFormError(null);
        }}
        allowedTypes={kindTypes.to}
        excludeAccountIds={form.fromAccountId ? [form.fromAccountId] : undefined}
        placeholder="Select destination account..."
        disabled={form.isSubmitting}
        className="h-7 text-xs"
      />
    </div>
  );

  const amountField = (
    <div className="space-y-1">
      <FieldLabel
        htmlFor="quick-entry-amount"
        required
        hint={
          form.evalPreview && !form.evalPreview.error ? (
            <Badge tone="accent" mono size="xs">
              = {form.evalPreview.formatted}
            </Badge>
          ) : (
            "Expr OK"
          )
        }
      >
        Amount
      </FieldLabel>
      <Input
        id="quick-entry-amount"
        inputSize="sm"
        mono
        value={form.amountExpression}
        onChange={(event) => {
          form.setAmountExpression(event.target.value);
          form.setFormError(null);
        }}
        placeholder="e.g. 45000 + 12500"
        aria-describedby={
          [
            form.evalPreview?.error ? "quick-entry-amount-error" : null,
            form.formError ? "quick-entry-form-error" : null,
          ]
            .filter(Boolean)
            .join(" ") || undefined
        }
        invalid={Boolean(form.evalPreview?.error || form.formError)}
        disabled={form.isSubmitting}
      />
      {form.evalPreview?.error && (
        <p id="quick-entry-amount-error" className="text-label text-negative">
          {form.evalPreview.error}
        </p>
      )}
    </div>
  );

  const currencyField = (
    <div className="space-y-1">
      <FieldLabel
        htmlFor="quick-entry-currency"
        hint={form.isFromCurrencyLocked ? "Locked" : "Selectable"}
      >
        Currency
      </FieldLabel>
      <Combobox
        id="quick-entry-currency"
        ariaLabel="Source currency"
        options={currencyOptions}
        value={form.resolvedSourceCurrency}
        onValueChange={(nextCode) => {
          form.setCurrencyOverride(nextCode);
          form.setFormError(null);
        }}
        disabled={form.isSubmitting || form.isFromCurrencyLocked}
        className="h-7 text-xs"
      />
    </div>
  );

  const tagsField = (
    <div className="space-y-1">
      <FieldLabel htmlFor="quick-entry-tags">Tags</FieldLabel>
      <TagInput
        id="quick-entry-tags"
        ariaLabel="Entry tags"
        value={form.entryTags}
        onChange={form.setEntryTags}
        suggestions={tagSuggestions}
        disabled={form.isSubmitting}
      />
    </div>
  );

  const actionButtons = (
    <>
      <Button
        type="button"
        variant="secondary"
        size="sm"
        leftIcon={<Save className="h-3.5 w-3.5" />}
        disabled={form.isSubmitting}
        loading={form.submittingMode === "draft"}
        onClick={() => void form.submitQuickEntry(true)}
      >
        Save Draft
      </Button>
      <Button
        type="submit"
        variant="primary"
        size="sm"
        leftIcon={<Send className="h-3.5 w-3.5" />}
        disabled={form.isSubmitting}
        loading={form.submittingMode === "post"}
      >
        Post ({formatShortcutChord(["Ctrl", "Enter"])})
      </Button>
    </>
  );

  const fxClearingPanel = form.isCrossCurrency && (
    <QuickFxFields
      sourceCurrency={form.resolvedSourceCurrency}
      targetCurrency={form.resolvedTargetCurrency}
      targetAmountExpression={form.targetAmountExpression}
      fxRateDecimal={form.fxRateDecimal}
      disabled={form.isSubmitting}
      onTargetAmountChange={(val) => {
        form.setTargetAmountExpression(val);
        if (val.trim().length > 0) {
          form.setFxRateDecimal("");
        }
        form.setFormError(null);
      }}
      onFxRateChange={(val) => {
        form.setFxRateDecimal(val);
        if (val.trim().length > 0) {
          form.setTargetAmountExpression("");
        }
        form.setFormError(null);
      }}
    />
  );

  return (
    <form
      onSubmit={form.handleSubmit}
      onKeyDown={form.handleFormKeyDown}
      noValidate
      className="space-y-3.5"
    >
      <div className="flex items-center justify-between gap-2">
        {kindTabs}
        <span className="font-mono text-caption uppercase tracking-wider text-ink-muted">
          {form.kind === "Expense"
            ? "Asset / Liability → Expense"
            : form.kind === "Income"
              ? "Income → Asset / Liability"
              : "Account → Account"}
        </span>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-[152px_1fr]">
        {dateField}
        {payeeField}
      </div>

      {descriptionField}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {fromAccountField}
        {toAccountField}
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_200px]">
        {amountField}
        {currencyField}
      </div>

      {fxClearingPanel}

      {tagsField}

      <FieldError id="quick-entry-form-error">{form.formError}</FieldError>

      <div className="flex items-center justify-end gap-2 border-t border-hairline pt-3">
        {actionButtons}
      </div>
    </form>
  );
}
