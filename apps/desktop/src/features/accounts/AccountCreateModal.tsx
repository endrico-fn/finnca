import {
  Button,
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  FieldError,
  FieldLabel,
  Input,
} from "@/components/ui";
import type { AccountListItem } from "@/lib/bindings";
import { cn } from "@/lib/cn";
import { AccountCreateClassificationFields } from "./AccountCreateClassificationFields";
import { AccountCreateCurrencyField } from "./AccountCreateCurrencyField";
import { AccountCreateOpeningSection } from "./AccountCreateOpeningSection";
import {
  type CashEquivalentChoice,
  type CashFlowActivityChoice,
  USER_ACCOUNT_TYPES,
  type UserAccountType,
} from "./accountMeta";
import { useAccountCreateForm } from "./useAccountCreateForm";

export interface AccountCreateModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  existingPaths: readonly string[];
  baseCurrency: string;
  defaultAccountType?: UserAccountType;
  initialPathPrefix?: string;
  onCreated?: (account: AccountListItem) => void;
}

export function AccountCreateModal({
  open,
  onOpenChange,
  existingPaths,
  baseCurrency,
  defaultAccountType = "Asset",
  initialPathPrefix,
  onCreated,
}: AccountCreateModalProps) {
  const form = useAccountCreateForm({
    open,
    onOpenChange,
    existingPaths,
    baseCurrency,
    defaultAccountType,
    initialPathPrefix,
    onCreated,
  });
  const {
    pathInputRef,
    accountType,
    path,
    isPlaceholder,
    currencyMode,
    currencyCode,
    description,
    cashFlowActivity,
    cashEquivalent,
    showOpeningBalance,
    openingAmount,
    openingDate,
    openingCurrency,
    isSubmitting,
    formError,
    currencyOptions,
    typeMeta,
    requiresSingleCurrency,
    isMultiCurrency,
    prefixSuggestions,
    pathError,
    currencyError,
    openingDateError,
    clearFormError,
  } = form;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="md">
        <DialogHeader>
          <DialogTitle>Create Account</DialogTitle>
          <DialogDescription>
            Add a flat colon-delimited account to your encrypted chart of accounts.
          </DialogDescription>
        </DialogHeader>

        <form
          onSubmit={(event) => void form.handleSubmit(event)}
          noValidate
          className="flex min-h-0 flex-auto flex-col"
        >
          <DialogBody className="space-y-4">
            <div className="space-y-1.5">
              <FieldLabel required>Account Type</FieldLabel>
              <div
                role="radiogroup"
                aria-label="Account Type"
                className="grid grid-cols-5 gap-1 rounded-xs border border-hairline bg-canvas p-0.5"
              >
                {USER_ACCOUNT_TYPES.map((item) => {
                  const selected = item.type === accountType;
                  return (
                    <label
                      key={item.type}
                      className={cn(
                        "rounded-xs px-2 py-1.5 text-center text-xs font-medium transition-colors duration-fast cursor-pointer select-none",
                        "focus-within:ring-2 focus-within:ring-inset focus-within:ring-accent",
                        selected
                          ? "bg-elevated text-ink shadow-[inset_0_0_0_1px_var(--color-accent-border)]"
                          : "text-ink-muted hover:text-ink",
                        isSubmitting && "pointer-events-none opacity-50",
                      )}
                    >
                      <input
                        type="radio"
                        name="create-account-type"
                        value={item.type}
                        checked={selected}
                        disabled={isSubmitting}
                        onChange={() => form.handleSelectAccountType(item.type)}
                        className="sr-only"
                      />
                      <span>{item.tabLabel}</span>
                    </label>
                  );
                })}
              </div>
            </div>

            <div className="space-y-1.5">
              <FieldLabel
                htmlFor="create-account-path"
                required
                hint={`Root: ${typeMeta.rootPrefix}`}
              >
                Account Path
              </FieldLabel>
              <Input
                ref={pathInputRef}
                id="create-account-path"
                mono
                value={path}
                onChange={(event) => form.handlePathChange(event.target.value)}
                placeholder={typeMeta.examplePath}
                invalid={Boolean(pathError)}
                aria-describedby={pathError ? "create-account-path-error" : undefined}
                disabled={isSubmitting}
              />
              <FieldError id="create-account-path-error">{pathError}</FieldError>

              <div className="flex flex-wrap items-center gap-1 pt-0.5">
                <span className="mr-1 font-mono text-caption uppercase tracking-wider text-ink-muted">
                  Prefixes:
                </span>
                {prefixSuggestions.map((prefix) => (
                  <button
                    key={prefix}
                    type="button"
                    onClick={() => form.handlePrefixChipClick(prefix)}
                    disabled={isSubmitting}
                    className="rounded-xs border border-hairline-strong bg-elevated px-1.5 py-0.5 font-mono text-label text-ink-secondary transition-colors hover:border-accent-border hover:text-accent cursor-pointer"
                  >
                    {prefix}
                  </button>
                ))}
              </div>
            </div>

            <label className="flex min-h-6 cursor-pointer items-start gap-2.5 rounded-xs border border-hairline bg-canvas px-3 py-2 text-xs">
              <input
                type="checkbox"
                checked={isPlaceholder}
                disabled={isSubmitting}
                onChange={(event) => form.handlePlaceholderChange(event.target.checked)}
                className="mt-0.5 h-4 w-4 accent-accent"
              />
              <span className="min-w-0 flex-1">
                <span className="block font-medium text-ink">Group / Placeholder account</span>
                <span className="block text-label text-ink-muted">
                  Organizes nested subaccounts and displays rolled-up totals without accepting
                  direct postings.
                </span>
              </span>
            </label>

            <AccountCreateCurrencyField
              requiresSingleCurrency={requiresSingleCurrency}
              currencyMode={currencyMode}
              onCurrencyModeChange={form.handleCurrencyModeChange}
              currencyCode={currencyCode}
              onCurrencyCodeChange={(value) => {
                form.setCurrencyCode(value);
                clearFormError();
              }}
              currencyError={currencyError}
              currencyOptions={currencyOptions}
              isSubmitting={isSubmitting}
            />

            <div className="space-y-1.5">
              <FieldLabel htmlFor="create-account-description" hint="Optional">
                Description
              </FieldLabel>
              <Input
                id="create-account-description"
                value={description}
                onChange={(event) => {
                  form.setDescription(event.target.value);
                  clearFormError();
                }}
                placeholder="Institution, account purpose, or notes"
                disabled={isSubmitting}
              />
            </div>

            <AccountCreateClassificationFields
              accountType={accountType}
              cashFlowActivity={cashFlowActivity}
              onCashFlowActivityChange={(value: CashFlowActivityChoice) => {
                form.setCashFlowActivity(value);
                clearFormError();
              }}
              cashEquivalent={cashEquivalent}
              onCashEquivalentChange={(value: CashEquivalentChoice) => {
                form.setCashEquivalent(value);
                clearFormError();
              }}
            />

            <AccountCreateOpeningSection
              accountType={accountType}
              isPlaceholder={isPlaceholder}
              showOpeningBalance={showOpeningBalance}
              onToggleOpeningBalance={() => form.setShowOpeningBalance((prev) => !prev)}
              openingAmount={openingAmount}
              onOpeningAmountChange={(value) => {
                form.setOpeningAmount(value);
                clearFormError();
              }}
              openingDate={openingDate}
              onOpeningDateChange={(value) => {
                form.setOpeningDate(value);
                clearFormError();
              }}
              openingDateError={openingDateError}
              isMultiCurrency={isMultiCurrency}
              openingCurrency={openingCurrency}
              onOpeningCurrencyChange={(value) => {
                form.setOpeningCurrency(value);
                clearFormError();
              }}
              currencyOptions={currencyOptions}
              isSubmitting={isSubmitting}
            />

            {formError && (
              <div
                role="alert"
                className="rounded-xs border border-negative-border bg-negative-subtle px-3 py-2 text-xs text-negative"
              >
                {formError}
              </div>
            )}
          </DialogBody>

          <DialogFooter>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => onOpenChange(false)}
              disabled={isSubmitting}
            >
              Cancel
            </Button>
            <Button type="submit" variant="primary" size="sm" loading={isSubmitting}>
              Create Account
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
