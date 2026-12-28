import { useQuery } from "@tanstack/react-query";
import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import {
  Button,
  Combobox,
  DateInput,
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
  ToggleSwitch,
} from "@/components/ui";
import { type BudgetPeriod, type BudgetProgressItem, commands } from "@/lib/bindings";
import { cn } from "@/lib/cn";
import {
  currenciesCatalogQueryKey,
  fetchCurrenciesFromIpc,
  toCurrencyComboboxOptions,
} from "@/lib/currencies";
import { isValidIsoDate } from "@/lib/dates";
import { formatFinncaError, formatMinorMoney } from "@/lib/format";
import { formatMinorBigIntDecimal } from "@/lib/money";
import { extractPathPrefixes } from "@/lib/pathFilter";
import { queryClient } from "@/lib/queryClient";
import { REPORTS_QUERY_KEY } from "@/lib/queryKeys";
import { useSessionStore } from "@/stores/sessionStore";
import { useUiStore } from "@/stores/uiStore";
import { PLANNING_QUERY_KEY } from "./queryKeys";

export interface BudgetModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  editingBudget?: BudgetProgressItem | null;
  existingPaths: readonly string[];
  baseCurrency: string;
  onSaved?: (budget: BudgetProgressItem) => void;
}

const PERIOD_OPTIONS: ReadonlyArray<{ value: BudgetPeriod; label: string; hint: string }> = [
  { value: "Monthly", label: "Monthly", hint: "Calendar month" },
  { value: "Quarterly", label: "Quarterly", hint: "Calendar quarter" },
  { value: "Yearly", label: "Yearly", hint: "Fiscal year" },
];

const EXPRESSION_OPERATOR_RE = /[+\-*/()]/;
const EVAL_DEBOUNCE_MS = 120;

export function BudgetModal({
  open,
  onOpenChange,
  editingBudget = null,
  existingPaths,
  baseCurrency,
  onSaved,
}: BudgetModalProps) {
  const session = useSessionStore((state) => state.session);
  const pushToast = useUiStore((state) => state.pushToast);
  const prefixInputRef = useRef<HTMLInputElement>(null);
  const evalSeqRef = useRef(0);

  const [accountPathPrefix, setAccountPathPrefix] = useState("Expenses");
  const [currencyCode, setCurrencyCode] = useState(baseCurrency);
  const [limitExpression, setLimitExpression] = useState("");
  const [periodType, setPeriodType] = useState<BudgetPeriod>("Monthly");
  const [startDate, setStartDate] = useState("");
  const [rollover, setRollover] = useState(false);
  const [isActive, setIsActive] = useState(true);
  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [evalPreview, setEvalPreview] = useState<{
    formatted: string;
    error: string | null;
  } | null>(null);

  const currenciesQuery = useQuery({
    queryKey: currenciesCatalogQueryKey(session?.vaultId),
    queryFn: fetchCurrenciesFromIpc,
    enabled: open,
  });

  const currencies = currenciesQuery.data ?? [];
  const currencyOptions = useMemo(() => toCurrencyComboboxOptions(currencies), [currencies]);
  const selectedCurrency = useMemo(
    () => currencies.find((currency) => currency.code === currencyCode),
    [currencies, currencyCode],
  );
  const selectedExponent = selectedCurrency?.exponent ?? editingBudget?.exponent ?? 2;
  const selectedSymbol = selectedCurrency?.symbol ?? editingBudget?.symbol ?? currencyCode;

  useEffect(() => {
    if (!open) {
      return;
    }
    if (editingBudget) {
      setAccountPathPrefix(editingBudget.accountPathPrefix);
      setCurrencyCode(editingBudget.currencyCode);
      setLimitExpression(
        formatMinorBigIntDecimal(BigInt(editingBudget.limitMinor), editingBudget.exponent),
      );
      setPeriodType(editingBudget.periodType);
      setStartDate(editingBudget.startDate ?? "");
      setRollover(editingBudget.rollover);
      setIsActive(editingBudget.isActive);
    } else {
      setAccountPathPrefix("");
      setCurrencyCode(baseCurrency);
      setLimitExpression("");
      setPeriodType("Monthly");
      setStartDate("");
      setRollover(false);
      setIsActive(true);
    }
    setFormError(null);
    setEvalPreview(null);
  }, [open, editingBudget, baseCurrency]);

  useEffect(() => {
    const trimmed = limitExpression.trim();
    if (!open || trimmed.length === 0 || !EXPRESSION_OPERATOR_RE.test(trimmed)) {
      evalSeqRef.current += 1;
      setEvalPreview(null);
      return;
    }

    const requestId = ++evalSeqRef.current;
    const timer = window.setTimeout(() => {
      void commands
        .evaluateAmountExpression(trimmed, selectedExponent)
        .then((result) => {
          if (requestId !== evalSeqRef.current) {
            return;
          }
          if (result.status === "ok") {
            setEvalPreview({
              formatted: formatMinorMoney(
                result.data.amountMinor,
                selectedExponent,
                selectedSymbol,
              ),
              error: null,
            });
          } else {
            setEvalPreview({
              formatted: "",
              error: formatFinncaError(result.error),
            });
          }
        })
        .catch(() => {
          if (requestId === evalSeqRef.current) {
            setEvalPreview(null);
          }
        });
    }, EVAL_DEBOUNCE_MS);

    return () => {
      window.clearTimeout(timer);
    };
  }, [open, limitExpression, selectedExponent, selectedSymbol]);

  const prefixSuggestions = useMemo(() => {
    const derived = extractPathPrefixes(existingPaths).filter(
      (prefix) => !prefix.startsWith("Trading"),
    );
    const expenseFirst = derived.filter(
      (prefix) => prefix === "Expenses" || prefix.startsWith("Expenses:"),
    );
    const others = derived.filter(
      (prefix) => prefix !== "Expenses" && !prefix.startsWith("Expenses:"),
    );
    const exactLeaves = existingPaths.filter((path) => path.startsWith("Expenses:"));
    return Array.from(new Set(["Expenses", ...expenseFirst, ...exactLeaves, ...others])).slice(
      0,
      10,
    );
  }, [existingPaths]);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmedPrefix = accountPathPrefix.trim();
    const trimmedLimit = limitExpression.trim();
    const trimmedCurrency = currencyCode.trim();

    if (trimmedPrefix.length === 0) {
      setFormError("Account path prefix is required (e.g. Expenses:Food).");
      return;
    }
    if (trimmedCurrency.length === 0) {
      setFormError("Select a budget currency.");
      return;
    }
    if (trimmedLimit.length === 0) {
      setFormError("Enter a positive budget spending limit or expression.");
      return;
    }
    const trimmedStartDate = startDate.trim();
    if (trimmedStartDate.length > 0 && !isValidIsoDate(trimmedStartDate)) {
      setFormError("Rollover start date must be a valid YYYY-MM-DD date.");
      return;
    }

    setFormError(null);
    setIsSubmitting(true);
    try {
      const result = await commands.upsertBudget({
        id: editingBudget?.id ?? null,
        accountPathPrefix: trimmedPrefix,
        currencyCode: trimmedCurrency,
        limitExpression: trimmedLimit,
        periodType,
        rollover,
        isActive,
        startDate: trimmedStartDate.length > 0 ? trimmedStartDate : null,
      });

      if (result.status === "error") {
        setFormError(formatFinncaError(result.error));
        return;
      }

      await Promise.all([
        queryClient.invalidateQueries({ queryKey: PLANNING_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: REPORTS_QUERY_KEY }),
      ]);

      pushToast({
        tone: "positive",
        title: editingBudget ? "Budget updated" : "Budget created",
        description: `${result.data.accountPathPrefix} (${result.data.currencyCode} · ${result.data.periodType})`,
      });

      onSaved?.(result.data);
      onOpenChange(false);
    } catch (error) {
      setFormError(error instanceof Error ? error.message : "Failed to save budget.");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="md">
        <DialogHeader>
          <DialogTitle>{editingBudget ? "Edit Path Budget" : "New Path Budget"}</DialogTitle>
          <DialogDescription>
            Track non-Draft spending across an exact account path or colon-delimited prefix.
          </DialogDescription>
        </DialogHeader>

        <form
          onSubmit={(event) => void handleSubmit(event)}
          noValidate
          aria-describedby={formError ? "budget-form-error" : undefined}
        >
          <DialogBody className="space-y-4">
            <div className="space-y-1.5">
              <FieldLabel htmlFor="budget-path-prefix" required>
                Account Path Prefix
              </FieldLabel>
              <Input
                ref={prefixInputRef}
                id="budget-path-prefix"
                mono
                value={accountPathPrefix}
                onChange={(event) => {
                  setAccountPathPrefix(event.target.value);
                  setFormError(null);
                }}
                placeholder="Expenses:Living:Groceries"
                invalid={Boolean(formError)}
                aria-describedby={formError ? "budget-form-error" : undefined}
                disabled={isSubmitting}
              />

              {prefixSuggestions.length > 0 && (
                <div className="flex flex-wrap items-center gap-1 pt-1">
                  <span className="mr-1 font-mono text-caption uppercase tracking-wider text-ink-muted">
                    Prefixes:
                  </span>
                  {prefixSuggestions.map((prefix) => (
                    <button
                      key={prefix}
                      type="button"
                      onClick={() => {
                        setAccountPathPrefix(prefix);
                        setFormError(null);
                        prefixInputRef.current?.focus();
                      }}
                      className={cn(
                        "rounded-xs border px-1.5 py-0.5 font-mono text-caption transition-colors cursor-pointer",
                        accountPathPrefix.trim() === prefix
                          ? "border-accent-border bg-accent-subtle text-accent"
                          : "border-hairline bg-canvas text-ink-muted hover:border-hairline-strong hover:text-ink",
                      )}
                    >
                      {prefix}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <FieldLabel htmlFor="budget-currency" required>
                  Currency
                </FieldLabel>
                <Combobox
                  id="budget-currency"
                  ariaLabel="Budget Currency"
                  options={currencyOptions}
                  value={currencyCode}
                  onValueChange={(value) => {
                    setCurrencyCode(value);
                    setFormError(null);
                  }}
                  placeholder="Select currency..."
                  searchPlaceholder="Filter currency code or name..."
                  disabled={isSubmitting || currenciesQuery.isLoading}
                />
              </div>

              <div className="space-y-1.5">
                <FieldLabel htmlFor="budget-limit-expression" required hint="Supports + - * /">
                  Period Limit
                </FieldLabel>
                <Input
                  id="budget-limit-expression"
                  mono
                  value={limitExpression}
                  onChange={(event) => {
                    setLimitExpression(event.target.value);
                    setFormError(null);
                  }}
                  placeholder="500.00 or 250 * 2"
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
            </div>

            <div className="space-y-1.5">
              <FieldLabel required>Evaluation Period</FieldLabel>
              <div
                role="radiogroup"
                aria-label="Budget evaluation period"
                className="grid grid-cols-3 gap-1.5"
              >
                {PERIOD_OPTIONS.map((option) => {
                  const selected = periodType === option.value;
                  return (
                    <label
                      key={option.value}
                      className={cn(
                        "flex flex-col items-start rounded-xs border px-2.5 py-2 text-left transition-colors cursor-pointer",
                        selected
                          ? "border-accent bg-accent-subtle text-ink"
                          : "border-hairline-strong bg-canvas text-ink-secondary hover:border-ink-subtle hover:bg-hover hover:text-ink",
                        isSubmitting && "pointer-events-none opacity-50",
                      )}
                    >
                      <input
                        type="radio"
                        name="budget-period"
                        value={option.value}
                        checked={selected}
                        disabled={isSubmitting}
                        onChange={() => setPeriodType(option.value)}
                        className="sr-only"
                      />
                      <span className="text-xs font-medium">{option.label}</span>
                      <span className="mt-0.5 text-caption text-ink-muted">{option.hint}</span>
                    </label>
                  );
                })}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="space-y-1.5">
                <FieldLabel htmlFor="budget-start-date" hint="Optional">
                  Tracking Start Date
                </FieldLabel>
                <DateInput
                  id="budget-start-date"
                  inputSize="sm"
                  value={startDate}
                  onValueChange={(next) => {
                    setStartDate(next);
                    setFormError(null);
                  }}
                  placeholder="YYYY-MM-DD"
                  disabled={isSubmitting}
                />
              </div>

              <div className="space-y-1.5">
                <FieldLabel htmlFor="budget-rollover" hint="Carries prior surplus">
                  Surplus Rollover
                </FieldLabel>
                <ToggleSwitch
                  id="budget-rollover"
                  label="Surplus Rollover"
                  checked={rollover}
                  onChange={setRollover}
                  disabled={isSubmitting}
                />
              </div>

              <div className="space-y-1.5">
                <FieldLabel htmlFor="budget-active">Rule State</FieldLabel>
                <ToggleSwitch
                  id="budget-active"
                  label="Budget Rule Active"
                  checked={isActive}
                  onChange={setIsActive}
                  onLabel="Active"
                  offLabel="Paused"
                  disabled={isSubmitting}
                />
              </div>
            </div>

            <FieldError id="budget-form-error">{formError}</FieldError>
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
              {editingBudget ? "Save Budget" : "Create Budget"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
