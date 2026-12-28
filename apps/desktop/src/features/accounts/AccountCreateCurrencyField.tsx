import { Combobox, type ComboboxOption, FieldError, FieldLabel } from "@/components/ui";
import { cn } from "@/lib/cn";
import type { AccountCurrencyMode } from "./useAccountCreateForm";

export interface AccountCreateCurrencyFieldProps {
  requiresSingleCurrency: boolean;
  currencyMode: AccountCurrencyMode;
  onCurrencyModeChange: (mode: AccountCurrencyMode) => void;
  currencyCode: string;
  onCurrencyCodeChange: (code: string) => void;
  currencyError: string | null;
  currencyOptions: ComboboxOption[];
  isSubmitting: boolean;
}

export function AccountCreateCurrencyField({
  requiresSingleCurrency,
  currencyMode,
  onCurrencyModeChange,
  currencyCode,
  onCurrencyCodeChange,
  currencyError,
  currencyOptions,
  isSubmitting,
}: AccountCreateCurrencyFieldProps) {
  if (requiresSingleCurrency) {
    return (
      <div className="space-y-1.5">
        <FieldLabel
          htmlFor="create-account-currency"
          required
          hint="Required for Assets & Liabilities"
        >
          Currency
        </FieldLabel>
        <Combobox
          id="create-account-currency"
          ariaLabel="Account currency"
          options={currencyOptions}
          value={currencyCode}
          onValueChange={onCurrencyCodeChange}
          placeholder="Select ISO-4217 currency..."
          searchPlaceholder="Search currency code or name..."
          invalid={Boolean(currencyError)}
          ariaDescribedBy={currencyError ? "create-account-currency-error" : undefined}
          disabled={isSubmitting}
        />
        <FieldError id="create-account-currency-error">{currencyError}</FieldError>
      </div>
    );
  }

  const modeButtonClass = (active: boolean) =>
    cn(
      "rounded-xs border px-2.5 py-1.5 text-left text-xs font-medium transition-colors duration-fast cursor-pointer",
      active
        ? "border-accent-border bg-accent-subtle text-ink"
        : "border-hairline-strong bg-canvas text-ink-muted hover:text-ink",
    );

  return (
    <div className="space-y-2">
      <FieldLabel hint="Multi-currency by default">Currency</FieldLabel>
      <div className="grid grid-cols-2 gap-1.5">
        <button
          type="button"
          aria-pressed={currencyMode === "multi"}
          onClick={() => onCurrencyModeChange("multi")}
          disabled={isSubmitting}
          className={modeButtonClass(currencyMode === "multi")}
        >
          Multi-currency (Default)
        </button>
        <button
          type="button"
          aria-pressed={currencyMode === "pinned"}
          onClick={() => onCurrencyModeChange("pinned")}
          disabled={isSubmitting}
          className={modeButtonClass(currencyMode === "pinned")}
        >
          Pin single currency
        </button>
      </div>

      {currencyMode === "pinned" && (
        <div className="space-y-1">
          <Combobox
            id="create-account-currency"
            ariaLabel="Account currency"
            options={currencyOptions}
            value={currencyCode}
            onValueChange={onCurrencyCodeChange}
            placeholder="Select ISO-4217 currency..."
            searchPlaceholder="Search currency code or name..."
            invalid={Boolean(currencyError)}
            ariaDescribedBy={currencyError ? "create-account-currency-error" : undefined}
            disabled={isSubmitting}
          />
          <FieldError id="create-account-currency-error">{currencyError}</FieldError>
        </div>
      )}
    </div>
  );
}
