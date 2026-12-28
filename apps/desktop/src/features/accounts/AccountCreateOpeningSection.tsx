import { ChevronDown, ChevronRight } from "lucide-react";
import {
  Combobox,
  type ComboboxOption,
  DateInput,
  FieldError,
  FieldLabel,
  Input,
} from "@/components/ui";
import type { AccountType } from "@/lib/bindings";

export interface AccountCreateOpeningSectionProps {
  accountType?: AccountType;
  isPlaceholder: boolean;
  showOpeningBalance: boolean;
  onToggleOpeningBalance: () => void;
  openingAmount: string;
  onOpeningAmountChange: (value: string) => void;
  openingDate: string;
  onOpeningDateChange: (value: string) => void;
  openingDateError: string | null;
  isMultiCurrency: boolean;
  openingCurrency: string;
  onOpeningCurrencyChange: (value: string) => void;
  currencyOptions: ComboboxOption[];
  isSubmitting: boolean;
}

export function AccountCreateOpeningSection({
  accountType,
  isPlaceholder,
  showOpeningBalance,
  onToggleOpeningBalance,
  openingAmount,
  onOpeningAmountChange,
  openingDate,
  onOpeningDateChange,
  openingDateError,
  isMultiCurrency,
  openingCurrency,
  onOpeningCurrencyChange,
  currencyOptions,
  isSubmitting,
}: AccountCreateOpeningSectionProps) {
  if (isPlaceholder || accountType === "Income" || accountType === "Expense") {
    return null;
  }

  return (
    <div className="rounded-xs border border-hairline bg-canvas/60">
      <button
        type="button"
        aria-expanded={showOpeningBalance}
        onClick={onToggleOpeningBalance}
        disabled={isSubmitting}
        className="flex w-full items-center justify-between px-3 py-2 text-left text-xs font-medium text-ink-secondary transition-colors hover:text-ink cursor-pointer"
      >
        <span className="inline-flex items-center gap-1.5">
          {showOpeningBalance ? (
            <ChevronDown aria-hidden="true" className="h-3.5 w-3.5 text-accent" />
          ) : (
            <ChevronRight aria-hidden="true" className="h-3.5 w-3.5 text-ink-muted" />
          )}
          <span>Opening Balance</span>
        </span>
        <span className="font-mono text-caption uppercase tracking-wider text-ink-muted">
          Optional
        </span>
      </button>

      {showOpeningBalance && (
        <div className="space-y-3 border-t border-hairline px-3 py-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <FieldLabel htmlFor="create-opening-amount" hint="Expr OK">
                Opening Balance Amount
              </FieldLabel>
              <Input
                id="create-opening-amount"
                mono
                value={openingAmount}
                onChange={(event) => onOpeningAmountChange(event.target.value)}
                placeholder="500.00 or 1000+250"
                disabled={isSubmitting}
              />
            </div>

            <div className="space-y-1.5">
              <FieldLabel htmlFor="create-opening-date" hint="YYYY-MM-DD">
                Opening Date
              </FieldLabel>
              <DateInput
                id="create-opening-date"
                value={openingDate}
                onValueChange={onOpeningDateChange}
                placeholder="YYYY-MM-DD"
                disabled={isSubmitting}
                containerClassName="w-full"
              />
            </div>
          </div>
          <FieldError id="create-opening-date-error">{openingDateError}</FieldError>

          {isMultiCurrency && (
            <div className="space-y-1.5">
              <FieldLabel htmlFor="create-opening-currency">Opening Currency</FieldLabel>
              <Combobox
                id="create-opening-currency"
                ariaLabel="Opening Currency"
                options={currencyOptions}
                value={openingCurrency}
                onValueChange={onOpeningCurrencyChange}
                placeholder="Select opening currency..."
                searchPlaceholder="Search currency code or name..."
                disabled={isSubmitting}
              />
            </div>
          )}

          <p className="text-label text-ink-muted">
            Posts an atomic opening balance offset against{" "}
            <span className="font-mono text-ink-secondary">Equity:Opening-Balances</span>.
          </p>
        </div>
      )}
    </div>
  );
}
