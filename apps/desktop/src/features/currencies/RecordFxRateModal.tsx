import { ArrowLeftRight } from "lucide-react";
import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import {
  Button,
  Combobox,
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
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui";
import { FX_QUERY_KEY } from "@/features/currencies/queryKeys";
import { type CurrencyDef, commands, type FxRateType } from "@/lib/bindings";
import { CURRENCIES_QUERY_KEY, toCurrencyComboboxOptions } from "@/lib/currencies";
import { getTodayIsoDate, isValidIsoDate } from "@/lib/dates";
import { formatFinncaError } from "@/lib/format";
import { queryClient } from "@/lib/queryClient";
import { useUiStore } from "@/stores/uiStore";

export interface RecordFxRateModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  currencies: readonly CurrencyDef[];
  baseCurrency: string;
  initialFromCurrency?: string;
  initialToCurrency?: string;
}

const RATE_TYPE_OPTIONS: ReadonlyArray<{
  value: Exclude<FxRateType, "Executed">;
  label: string;
  hint: string;
}> = [
  { value: "Spot", label: "Spot", hint: "Market spot quote" },
  { value: "Closing", label: "Closing", hint: "Balance sheet valuation rate" },
  { value: "Average", label: "Average", hint: "Income statement average rate" },
];

function validatePositiveRate(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return "Exchange rate is required.";
  }
  if (trimmed.includes("_") || !/^\d+(\.\d+)?$/.test(trimmed)) {
    return "Enter a positive decimal number (e.g. 16250.50).";
  }
  const numeric = Number(trimmed);
  if (!Number.isFinite(numeric) || numeric <= 0) {
    return "Exchange rate must be greater than zero.";
  }
  return null;
}

/**
 * Modal dialog for recording a manual foreign-exchange rate snapshot (`Spot`, `Closing`, or `Average`).
 */
export function RecordFxRateModal({
  open,
  onOpenChange,
  currencies,
  baseCurrency,
  initialFromCurrency,
  initialToCurrency,
}: RecordFxRateModalProps) {
  const pushToast = useUiStore((state) => state.pushToast);

  const [fromCurrency, setFromCurrency] = useState("");
  const [toCurrency, setToCurrency] = useState(baseCurrency);
  const [rateDecimal, setRateDecimal] = useState("");
  const [rateType, setRateType] = useState<Exclude<FxRateType, "Executed">>("Spot");
  const [observedAt, setObservedAt] = useState(getTodayIsoDate);
  const [submitted, setSubmitted] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const wasOpenRef = useRef(false);

  const currencyOptions = useMemo(() => toCurrencyComboboxOptions(currencies), [currencies]);

  useEffect(() => {
    const wasOpen = wasOpenRef.current;
    wasOpenRef.current = open;
    if (!open || wasOpen) {
      return;
    }
    const defaultTo = initialToCurrency ?? baseCurrency;
    const fallbackFrom =
      initialFromCurrency ??
      currencies.find((item) => item.code !== defaultTo)?.code ??
      (defaultTo === "USD" ? "EUR" : "USD");

    setFromCurrency(fallbackFrom);
    setToCurrency(defaultTo);
    setRateDecimal("");
    setRateType("Spot");
    setObservedAt(getTodayIsoDate());
    setSubmitted(false);
    setIsSubmitting(false);
    setFormError(null);
  }, [open, baseCurrency, currencies, initialFromCurrency, initialToCurrency]);

  const pairError =
    submitted && (!fromCurrency || !toCurrency)
      ? "Select both source and target currencies."
      : submitted && fromCurrency === toCurrency
        ? "Source and target currencies must differ."
        : null;
  const rateError = submitted ? validatePositiveRate(rateDecimal) : null;
  const dateError =
    submitted && !isValidIsoDate(observedAt) ? "Enter a valid YYYY-MM-DD observation date." : null;

  const reciprocalPreview = useMemo(() => {
    if (validatePositiveRate(rateDecimal) !== null || !fromCurrency || !toCurrency) {
      return null;
    }
    const val = Number(rateDecimal.trim());
    if (!Number.isFinite(val) || val <= 0) {
      return null;
    }
    const inverse = 1 / val;
    return `1 ${toCurrency} ≈ ${inverse.toPrecision(6)} ${fromCurrency}`;
  }, [rateDecimal, fromCurrency, toCurrency]);

  const handleSwapPair = () => {
    setFromCurrency(toCurrency);
    setToCurrency(fromCurrency);
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSubmitted(true);
    setFormError(null);

    if (
      !fromCurrency ||
      !toCurrency ||
      fromCurrency === toCurrency ||
      validatePositiveRate(rateDecimal) !== null ||
      !isValidIsoDate(observedAt)
    ) {
      return;
    }

    setIsSubmitting(true);
    try {
      const result = await commands.recordFxRate({
        fromCurrency,
        toCurrency,
        rateDecimal: rateDecimal.trim(),
        rateType,
        observedAt: observedAt.trim(),
      });

      if (result.status === "error") {
        setFormError(formatFinncaError(result.error));
        return;
      }

      await Promise.all([
        queryClient.invalidateQueries({ queryKey: FX_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: CURRENCIES_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: ["reports"] }),
      ]);

      pushToast({
        tone: "positive",
        title: "FX rate recorded",
        description: `1 ${result.data.fromCurrency} = ${result.data.rateDecimal} ${result.data.toCurrency} (${result.data.observedAt})`,
      });
      onOpenChange(false);
    } catch (error) {
      setFormError(error instanceof Error ? error.message : "Failed to record FX rate.");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="md">
        <form onSubmit={handleSubmit} noValidate>
          <DialogHeader>
            <DialogTitle>Record FX Rate Snapshot</DialogTitle>
            <DialogDescription>
              Log a manual market quote. Finnca resolves multi-hop and inverse paths automatically
              from stored snapshots.
            </DialogDescription>
          </DialogHeader>

          <DialogBody className="space-y-4">
            {formError && (
              <div
                role="alert"
                className="rounded-sm border border-negative-border bg-negative-subtle px-3 py-2 text-xs text-negative"
              >
                {formError}
              </div>
            )}

            <div className="space-y-1.5">
              <div className="grid grid-cols-[1fr_auto_1fr] items-end gap-2">
                <div className="space-y-1.5">
                  <FieldLabel htmlFor="fx-from-currency" required>
                    From Currency
                  </FieldLabel>
                  <Combobox
                    id="fx-from-currency"
                    ariaLabel="From Currency"
                    options={currencyOptions}
                    value={fromCurrency}
                    onValueChange={setFromCurrency}
                    placeholder="Select source..."
                    invalid={Boolean(pairError)}
                  />
                </div>

                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-label="Swap currency pair"
                  onClick={handleSwapPair}
                  className="mb-0.5"
                >
                  <ArrowLeftRight className="h-3.5 w-3.5" />
                </Button>

                <div className="space-y-1.5">
                  <FieldLabel htmlFor="fx-to-currency" required>
                    To Currency
                  </FieldLabel>
                  <Combobox
                    id="fx-to-currency"
                    ariaLabel="To Currency"
                    options={currencyOptions}
                    value={toCurrency}
                    onValueChange={setToCurrency}
                    placeholder="Select target..."
                    invalid={Boolean(pairError)}
                  />
                </div>
              </div>
              <FieldError>{pairError}</FieldError>
            </div>

            <div className="space-y-1.5">
              <FieldLabel
                htmlFor="fx-rate-decimal"
                required
                hint={
                  fromCurrency && toCurrency ? `1 ${fromCurrency} = ? ${toCurrency}` : undefined
                }
              >
                Exchange Rate
              </FieldLabel>
              <Input
                id="fx-rate-decimal"
                mono
                value={rateDecimal}
                onChange={(event) => setRateDecimal(event.target.value)}
                placeholder="16000.00"
                invalid={Boolean(rateError)}
              />
              {reciprocalPreview && !rateError && (
                <p className="font-mono text-[11px] text-ink-muted">{reciprocalPreview}</p>
              )}
              <FieldError>{rateError}</FieldError>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <FieldLabel htmlFor="fx-rate-type" required>
                  Rate Type
                </FieldLabel>
                <Select
                  value={rateType}
                  onValueChange={(value) => setRateType(value as Exclude<FxRateType, "Executed">)}
                >
                  <SelectTrigger id="fx-rate-type" aria-label="Rate Type">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {RATE_TYPE_OPTIONS.map((item) => (
                      <SelectItem key={item.value} value={item.value}>
                        <span>{item.label}</span>
                        <span className="ml-2 text-[11px] text-ink-muted">· {item.hint}</span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5">
                <FieldLabel htmlFor="fx-observed-at" required>
                  Observed Date
                </FieldLabel>
                <Input
                  id="fx-observed-at"
                  type="date"
                  mono
                  value={observedAt}
                  onChange={(event) => setObservedAt(event.target.value)}
                  invalid={Boolean(dateError)}
                />
                <FieldError>{dateError}</FieldError>
              </div>
            </div>
          </DialogBody>

          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={isSubmitting}
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            <Button type="submit" variant="primary" size="sm" loading={isSubmitting}>
              Record Rate
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
