import {
  AccountPathPicker,
  Combobox,
  FieldError,
  FieldLabel,
  Input,
  SegmentedControl,
  TagInput,
} from "@/components/ui";
import type { AccountListItem, TagItem } from "@/lib/bindings";
import { cn } from "@/lib/cn";
import type { ScheduledFormController } from "./useScheduledForm";

export interface ScheduledTemplateSectionProps {
  form: ScheduledFormController;
  accounts: readonly AccountListItem[];
  tagSuggestions: readonly TagItem[];
}

export function ScheduledTemplateSection({
  form,
  accounts,
  tagSuggestions,
}: ScheduledTemplateSectionProps) {
  const {
    kind,
    kindTypes,
    isSubmitting,
    fromAccountId,
    toAccountId,
    currencyMismatchMessage,
    formError,
    payee,
    description,
    amountExpression,
    evalPreview,
    resolvedCurrencyCode,
    isCurrencyLocked,
    currencyOptions,
    entryTags,
  } = form;

  const accountDescribedBy = currencyMismatchMessage
    ? "scheduled-currency-error"
    : formError
      ? "scheduled-form-error"
      : undefined;

  return (
    <div className="space-y-3 rounded-xs border border-hairline bg-canvas/60 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-mono text-caption font-medium uppercase tracking-wider text-ink-muted">
          Entry Template
        </span>
        <SegmentedControl
          ariaLabel="Scheduled entry kind"
          value={kind}
          onValueChange={form.handleKindChange}
          options={[
            { value: "Expense", label: "Expense" },
            { value: "Income", label: "Income" },
            { value: "Transfer", label: "Transfer" },
          ]}
        />
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <FieldLabel htmlFor="scheduled-from-account" required>
            From Account
          </FieldLabel>
          <AccountPathPicker
            id="scheduled-from-account"
            ariaLabel="Scheduled From Account"
            accounts={accounts}
            allowedTypes={kindTypes.from}
            excludeAccountIds={toAccountId ? [toAccountId] : undefined}
            value={fromAccountId}
            onValueChange={form.handleFromAccountChange}
            placeholder="Select source account..."
            invalid={Boolean(currencyMismatchMessage)}
            ariaDescribedBy={accountDescribedBy}
            disabled={isSubmitting}
          />
        </div>

        <div className="space-y-1.5">
          <FieldLabel htmlFor="scheduled-to-account" required>
            To Account
          </FieldLabel>
          <AccountPathPicker
            id="scheduled-to-account"
            ariaLabel="Scheduled To Account"
            accounts={accounts}
            allowedTypes={kindTypes.to}
            excludeAccountIds={fromAccountId ? [fromAccountId] : undefined}
            value={toAccountId}
            onValueChange={form.handleToAccountChange}
            placeholder="Select destination account..."
            invalid={Boolean(currencyMismatchMessage)}
            ariaDescribedBy={accountDescribedBy}
            disabled={isSubmitting}
          />
        </div>
      </div>

      <FieldError id="scheduled-currency-error">{currencyMismatchMessage}</FieldError>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
        <div className="space-y-1.5 sm:col-span-4">
          <FieldLabel htmlFor="scheduled-payee">Payee</FieldLabel>
          <Input
            id="scheduled-payee"
            value={payee}
            onChange={(event) => form.setPayee(event.target.value)}
            placeholder="Counterparty"
            disabled={isSubmitting}
          />
        </div>

        <div className="space-y-1.5 sm:col-span-8">
          <FieldLabel htmlFor="scheduled-description">Description</FieldLabel>
          <Input
            id="scheduled-description"
            value={description}
            onChange={(event) => form.setDescription(event.target.value)}
            placeholder="Journal entry description"
            disabled={isSubmitting}
          />
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
        <div className="space-y-1.5 sm:col-span-5">
          <FieldLabel htmlFor="scheduled-amount-expression" required hint="Supports + - * /">
            Amount
          </FieldLabel>
          <Input
            id="scheduled-amount-expression"
            mono
            value={amountExpression}
            onChange={(event) => {
              form.setAmountExpression(event.target.value);
              form.clearFormError();
            }}
            placeholder="1250.00"
            disabled={isSubmitting}
          />
          {evalPreview && (
            <p
              className={cn(
                "font-mono text-caption",
                evalPreview.error ? "text-negative" : "text-accent",
              )}
            >
              {evalPreview.error ? evalPreview.error : `= ${evalPreview.formatted}`}
            </p>
          )}
        </div>

        <div className="space-y-1.5 sm:col-span-3">
          <FieldLabel htmlFor="scheduled-currency">Currency</FieldLabel>
          <Combobox
            id="scheduled-currency"
            ariaLabel="Scheduled Currency"
            options={currencyOptions}
            value={resolvedCurrencyCode}
            onValueChange={form.setCurrencyOverride}
            disabled={isSubmitting || isCurrencyLocked}
          />
        </div>

        <div className="space-y-1.5 sm:col-span-4">
          <FieldLabel htmlFor="scheduled-tags">Tags</FieldLabel>
          <TagInput
            id="scheduled-tags"
            ariaLabel="Scheduled entry tags"
            value={entryTags}
            onChange={form.setEntryTags}
            suggestions={tagSuggestions}
            disabled={isSubmitting}
          />
        </div>
      </div>
    </div>
  );
}
