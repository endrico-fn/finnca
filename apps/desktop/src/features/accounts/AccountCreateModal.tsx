import { useQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronRight } from "lucide-react";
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
import { type AccountListItem, commands } from "@/lib/bindings";
import { cn } from "@/lib/cn";
import {
  currenciesCatalogQueryKey,
  fetchCurrenciesFromIpc,
  toCurrencyComboboxOptions,
} from "@/lib/currencies";
import { getTodayIsoDate, isValidIsoDate } from "@/lib/dates";
import { formatFinncaError } from "@/lib/format";
import { extractPathPrefixes } from "@/lib/pathFilter";
import { queryClient } from "@/lib/queryClient";
import { useSessionStore } from "@/stores/sessionStore";
import { useUiStore } from "@/stores/uiStore";
import {
  AUTO_CLASSIFICATION,
  CASH_FLOW_ACTIVITIES,
  type CashEquivalentChoice,
  type CashFlowActivityChoice,
  formatCashEquivalentChoice,
  getAccountTypeMeta,
  inferAccountTypeFromPath,
  parseCashEquivalentChoice,
  replacePathRootPrefix,
  USER_ACCOUNT_TYPES,
  type UserAccountType,
  validateAccountPathInput,
} from "./accountMeta";
import { ACCOUNTS_QUERY_KEY } from "./queryKeys";

export interface AccountCreateModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  existingPaths: readonly string[];
  baseCurrency: string;
  defaultAccountType?: UserAccountType;
  initialPathPrefix?: string;
  onCreated?: (account: AccountListItem) => void;
}

type CurrencyMode = "multi" | "pinned";

export function AccountCreateModal({
  open,
  onOpenChange,
  existingPaths,
  baseCurrency,
  defaultAccountType = "Asset",
  initialPathPrefix,
  onCreated,
}: AccountCreateModalProps) {
  const session = useSessionStore((state) => state.session);
  const pushToast = useUiStore((state) => state.pushToast);
  const pathInputRef = useRef<HTMLInputElement>(null);

  const [accountType, setAccountType] = useState<UserAccountType>(defaultAccountType);
  const [path, setPath] = useState("");
  const [isPlaceholder, setIsPlaceholder] = useState(false);
  const [currencyMode, setCurrencyMode] = useState<CurrencyMode>("pinned");
  const [currencyCode, setCurrencyCode] = useState(baseCurrency);
  const [description, setDescription] = useState("");
  const [cashFlowActivity, setCashFlowActivity] =
    useState<CashFlowActivityChoice>(AUTO_CLASSIFICATION);
  const [cashEquivalent, setCashEquivalent] = useState<CashEquivalentChoice>(AUTO_CLASSIFICATION);
  const [showOpeningBalance, setShowOpeningBalance] = useState(false);
  const [openingAmount, setOpeningAmount] = useState("");
  const [openingDate, setOpeningDate] = useState(getTodayIsoDate);
  const [openingCurrency, setOpeningCurrency] = useState(baseCurrency);
  const [submitted, setSubmitted] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const currenciesQuery = useQuery({
    queryKey: currenciesCatalogQueryKey(session?.vaultId),
    queryFn: fetchCurrenciesFromIpc,
    enabled: open,
  });

  const currencyOptions = useMemo(
    () => toCurrencyComboboxOptions(currenciesQuery.data ?? []),
    [currenciesQuery.data],
  );

  useEffect(() => {
    if (!open) {
      return;
    }
    const cleanPrefix = initialPathPrefix?.trim().replace(/:+$/, "") ?? "";
    const inferredType =
      (cleanPrefix ? inferAccountTypeFromPath(cleanPrefix) : null) ?? defaultAccountType;
    const initialMeta = getAccountTypeMeta(inferredType);
    setAccountType(inferredType);
    setPath(cleanPrefix ? `${cleanPrefix}:` : "");
    setIsPlaceholder(false);
    setCurrencyMode(initialMeta.requiresSingleCurrency ? "pinned" : "multi");
    setCurrencyCode(baseCurrency);
    setDescription("");
    setCashFlowActivity(AUTO_CLASSIFICATION);
    setCashEquivalent(AUTO_CLASSIFICATION);
    setShowOpeningBalance(false);
    setOpeningAmount("");
    setOpeningDate(getTodayIsoDate());
    setOpeningCurrency(baseCurrency);
    setSubmitted(false);
    setFormError(null);
  }, [open, defaultAccountType, initialPathPrefix, baseCurrency]);

  const typeMeta = getAccountTypeMeta(accountType);
  const requiresSingleCurrency = typeMeta.requiresSingleCurrency && !isPlaceholder;
  const isMultiCurrency = !requiresSingleCurrency && currencyMode === "multi";

  const prefixSuggestions = useMemo(() => {
    const derived = extractPathPrefixes(existingPaths).filter(
      (prefix) => prefix === typeMeta.rootPrefix || prefix.startsWith(`${typeMeta.rootPrefix}:`),
    );
    return Array.from(new Set([typeMeta.rootPrefix, ...derived])).slice(0, 8);
  }, [existingPaths, typeMeta.rootPrefix]);

  const trimmedPath = path.trim();
  const pathError = submitted ? validateAccountPathInput(trimmedPath) : null;
  const currencyError =
    submitted && !isMultiCurrency && currencyCode.trim().length === 0
      ? "Select a currency for this account."
      : null;

  const trimmedOpeningAmount = openingAmount.trim();
  const trimmedOpeningDate = openingDate.trim();
  const openingDateError =
    submitted &&
    showOpeningBalance &&
    trimmedOpeningAmount.length > 0 &&
    trimmedOpeningDate.length > 0 &&
    !isValidIsoDate(trimmedOpeningDate)
      ? "Opening balance date must be a valid YYYY-MM-DD date."
      : null;

  const handleSelectAccountType = (nextType: UserAccountType) => {
    setAccountType(nextType);
    setPath((prev) => replacePathRootPrefix(prev, nextType));
    if (nextType !== "Asset") {
      setCashEquivalent(AUTO_CLASSIFICATION);
    }
    setFormError(null);

    const nextMeta = getAccountTypeMeta(nextType);
    if (nextMeta.requiresSingleCurrency) {
      setCurrencyMode("pinned");
      if (currencyCode.trim().length === 0) {
        setCurrencyCode(baseCurrency);
      }
    } else if (typeMeta.requiresSingleCurrency) {
      setCurrencyMode("multi");
    }
  };

  const handlePathChange = (nextValue: string) => {
    setPath(nextValue);
    setFormError(null);
    if (nextValue.includes(":")) {
      const inferred = inferAccountTypeFromPath(nextValue);
      if (inferred && inferred !== accountType) {
        setAccountType(inferred);
        if (inferred !== "Asset") {
          setCashEquivalent(AUTO_CLASSIFICATION);
        }
        const inferredMeta = getAccountTypeMeta(inferred);
        if (inferredMeta.requiresSingleCurrency) {
          setCurrencyMode("pinned");
          if (currencyCode.trim().length === 0) {
            setCurrencyCode(baseCurrency);
          }
        } else if (typeMeta.requiresSingleCurrency) {
          setCurrencyMode("multi");
        }
      }
    }
  };

  const handlePrefixChipClick = (prefix: string) => {
    setPath(`${prefix}:`);
    setFormError(null);
    pathInputRef.current?.focus();
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSubmitted(true);
    setFormError(null);

    const nextPathError = validateAccountPathInput(trimmedPath);
    const nextCurrencyError =
      !isMultiCurrency && currencyCode.trim().length === 0
        ? "Select a currency for this account."
        : null;
    const hasOpeningAmount =
      !isPlaceholder && showOpeningBalance && trimmedOpeningAmount.length > 0;
    const nextOpeningDateError =
      hasOpeningAmount && trimmedOpeningDate.length > 0 && !isValidIsoDate(trimmedOpeningDate)
        ? "Opening balance date must be a valid YYYY-MM-DD date."
        : null;

    if (nextPathError || nextCurrencyError || nextOpeningDateError) {
      return;
    }

    setIsSubmitting(true);
    try {
      const result = await commands.createAccount({
        path: trimmedPath,
        currencyCode: isMultiCurrency ? null : currencyCode.trim(),
        description: description.trim(),
        openingBalanceExpression: hasOpeningAmount ? trimmedOpeningAmount : null,
        openingBalanceDate: hasOpeningAmount ? trimmedOpeningDate || null : null,
        openingBalanceCurrency:
          hasOpeningAmount && isMultiCurrency ? openingCurrency.trim() || null : null,
        isPlaceholder,
        cashFlowActivity: cashFlowActivity === AUTO_CLASSIFICATION ? null : cashFlowActivity,
        isCashEquivalent:
          accountType === "Asset" ? parseCashEquivalentChoice(cashEquivalent) : null,
      });

      if (result.status === "error") {
        setFormError(formatFinncaError(result.error));
        return;
      }

      const activeSession = useSessionStore.getState().session;
      if (activeSession) {
        useSessionStore.getState().setUnlocked({
          ...activeSession,
          accountCount: activeSession.accountCount + 1,
        });
      }

      await queryClient.invalidateQueries({ queryKey: ACCOUNTS_QUERY_KEY });

      pushToast({
        tone: "positive",
        title: "Account created",
        description: result.data.path,
      });

      onCreated?.(result.data);
      onOpenChange(false);
    } catch (error) {
      setFormError(error instanceof Error ? error.message : "Failed to create account.");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="md">
        <DialogHeader>
          <DialogTitle>Create Account</DialogTitle>
          <DialogDescription>
            Add a flat colon-delimited account to your encrypted chart of accounts.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={(event) => void handleSubmit(event)} noValidate>
          <DialogBody className="max-h-[72vh] space-y-4 overflow-y-auto">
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
                        "rounded-xs px-2 py-1.5 text-center text-xs font-medium transition-colors duration-100 cursor-pointer select-none",
                        "focus-within:ring-1 focus-within:ring-accent",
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
                        onChange={() => handleSelectAccountType(item.type)}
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
                onChange={(event) => handlePathChange(event.target.value)}
                placeholder={typeMeta.examplePath}
                invalid={Boolean(pathError)}
                disabled={isSubmitting}
              />
              <FieldError>{pathError}</FieldError>

              <div className="flex flex-wrap items-center gap-1 pt-0.5">
                <span className="mr-1 font-mono text-caption uppercase tracking-wider text-ink-muted">
                  Prefixes:
                </span>
                {prefixSuggestions.map((prefix) => (
                  <button
                    key={prefix}
                    type="button"
                    onClick={() => handlePrefixChipClick(prefix)}
                    disabled={isSubmitting}
                    className="rounded-xs border border-hairline-strong bg-elevated px-1.5 py-0.5 font-mono text-label text-ink-secondary transition-colors hover:border-accent-border hover:text-accent cursor-pointer"
                  >
                    {prefix}
                  </button>
                ))}
              </div>
            </div>

            <label className="flex cursor-pointer items-start gap-2.5 rounded-xs border border-hairline bg-canvas px-3 py-2 text-xs">
              <input
                type="checkbox"
                checked={isPlaceholder}
                disabled={isSubmitting}
                onChange={(event) => {
                  const checked = event.target.checked;
                  setIsPlaceholder(checked);
                  if (checked) {
                    setShowOpeningBalance(false);
                    setCurrencyMode("multi");
                  } else if (typeMeta.requiresSingleCurrency) {
                    setCurrencyMode("pinned");
                    if (currencyCode.trim().length === 0) {
                      setCurrencyCode(baseCurrency);
                    }
                  }
                  setFormError(null);
                }}
                className="mt-0.5 h-3.5 w-3.5 accent-accent"
              />
              <span className="min-w-0 flex-1">
                <span className="block font-medium text-ink">Group / Placeholder account</span>
                <span className="block text-label text-ink-muted">
                  Organizes nested subaccounts and displays rolled-up totals without accepting
                  direct postings.
                </span>
              </span>
            </label>

            {requiresSingleCurrency ? (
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
                  onValueChange={(value) => {
                    setCurrencyCode(value);
                    setFormError(null);
                  }}
                  placeholder="Select ISO-4217 currency..."
                  searchPlaceholder="Search currency code or name..."
                  invalid={Boolean(currencyError)}
                  disabled={isSubmitting}
                />
                <FieldError>{currencyError}</FieldError>
              </div>
            ) : (
              <div className="space-y-2">
                <FieldLabel hint="Multi-currency by default">Currency</FieldLabel>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    aria-pressed={currencyMode === "multi"}
                    onClick={() => {
                      setCurrencyMode("multi");
                      setFormError(null);
                    }}
                    disabled={isSubmitting}
                    className={cn(
                      "rounded-xs border px-2.5 py-1.5 text-left text-xs font-medium transition-colors duration-100 cursor-pointer",
                      currencyMode === "multi"
                        ? "border-accent-border bg-accent-subtle text-ink"
                        : "border-hairline-strong bg-canvas text-ink-muted hover:text-ink",
                    )}
                  >
                    Multi-currency (Default)
                  </button>
                  <button
                    type="button"
                    aria-pressed={currencyMode === "pinned"}
                    onClick={() => {
                      setCurrencyMode("pinned");
                      if (!currencyCode) {
                        setCurrencyCode(baseCurrency);
                      }
                      setFormError(null);
                    }}
                    disabled={isSubmitting}
                    className={cn(
                      "rounded-xs border px-2.5 py-1.5 text-left text-xs font-medium transition-colors duration-100 cursor-pointer",
                      currencyMode === "pinned"
                        ? "border-accent-border bg-accent-subtle text-ink"
                        : "border-hairline-strong bg-canvas text-ink-muted hover:text-ink",
                    )}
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
                      onValueChange={(value) => {
                        setCurrencyCode(value);
                        setFormError(null);
                      }}
                      placeholder="Select ISO-4217 currency..."
                      searchPlaceholder="Search currency code or name..."
                      invalid={Boolean(currencyError)}
                      disabled={isSubmitting}
                    />
                    <FieldError>{currencyError}</FieldError>
                  </div>
                )}
              </div>
            )}

            <div className="space-y-1.5">
              <FieldLabel htmlFor="create-account-description" hint="Optional">
                Description
              </FieldLabel>
              <Input
                id="create-account-description"
                value={description}
                onChange={(event) => {
                  setDescription(event.target.value);
                  setFormError(null);
                }}
                placeholder="Institution, account purpose, or notes"
                disabled={isSubmitting}
              />
            </div>

            <div className="space-y-3 rounded-xs border border-hairline bg-canvas/60 px-3 py-3">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-caption font-medium uppercase tracking-wider text-ink-muted">
                  Classification
                </span>
                <span className="text-caption text-ink-subtle">Reports &amp; cash flow</span>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <FieldLabel htmlFor="create-cash-flow-activity" hint="Auto infers from path">
                    Cash Flow Activity
                  </FieldLabel>
                  <Select
                    value={cashFlowActivity}
                    onValueChange={(value) => {
                      setCashFlowActivity(value as CashFlowActivityChoice);
                      setFormError(null);
                    }}
                  >
                    <SelectTrigger id="create-cash-flow-activity" aria-label="Cash flow activity">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={AUTO_CLASSIFICATION}>Auto (Inferred)</SelectItem>
                      {CASH_FLOW_ACTIVITIES.map((item) => (
                        <SelectItem key={item.value} value={item.value}>
                          <span>{item.label}</span>
                          <span className="ml-2 text-label text-ink-muted">· {item.hint}</span>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                {accountType === "Asset" && (
                  <div className="space-y-1.5">
                    <FieldLabel htmlFor="create-cash-equivalent" hint="Liquidity treatment">
                      Cash Equivalent
                    </FieldLabel>
                    <Select
                      value={cashEquivalent}
                      onValueChange={(value) => {
                        setCashEquivalent(value as CashEquivalentChoice);
                        setFormError(null);
                      }}
                    >
                      <SelectTrigger id="create-cash-equivalent" aria-label="Cash equivalent">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value={AUTO_CLASSIFICATION}>Auto (Inferred)</SelectItem>
                        <SelectItem value={formatCashEquivalentChoice(true)}>
                          Cash equivalent
                        </SelectItem>
                        <SelectItem value={formatCashEquivalentChoice(false)}>
                          Non-cash asset
                        </SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                )}
              </div>
              <p className="text-label text-ink-muted">
                Classification drives the cash flow statement, liquidity metrics, and runway. Auto
                uses path-based heuristics until overridden.
              </p>
            </div>

            {!isPlaceholder && (
              <div className="rounded-xs border border-hairline bg-canvas/60">
                <button
                  type="button"
                  aria-expanded={showOpeningBalance}
                  onClick={() => setShowOpeningBalance((prev) => !prev)}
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
                          onChange={(event) => {
                            setOpeningAmount(event.target.value);
                            setFormError(null);
                          }}
                          placeholder="500.00 or 1000+250"
                          disabled={isSubmitting}
                        />
                      </div>

                      <div className="space-y-1.5">
                        <FieldLabel htmlFor="create-opening-date" hint="YYYY-MM-DD">
                          Opening Date
                        </FieldLabel>
                        <Input
                          id="create-opening-date"
                          mono
                          value={openingDate}
                          onChange={(event) => {
                            setOpeningDate(event.target.value);
                            setFormError(null);
                          }}
                          placeholder="YYYY-MM-DD"
                          invalid={Boolean(openingDateError)}
                          disabled={isSubmitting}
                        />
                      </div>
                    </div>
                    <FieldError>{openingDateError}</FieldError>

                    {isMultiCurrency && (
                      <div className="space-y-1.5">
                        <FieldLabel htmlFor="create-opening-currency">Opening Currency</FieldLabel>
                        <Combobox
                          id="create-opening-currency"
                          ariaLabel="Opening Currency"
                          options={currencyOptions}
                          value={openingCurrency}
                          onValueChange={(value) => {
                            setOpeningCurrency(value);
                            setFormError(null);
                          }}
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
            )}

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
