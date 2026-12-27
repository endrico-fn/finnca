import { useQuery } from "@tanstack/react-query";
import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { type AccountListItem, commands } from "@/lib/bindings";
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
  type CashEquivalentChoice,
  type CashFlowActivityChoice,
  getAccountTypeMeta,
  inferAccountTypeFromPath,
  parseCashEquivalentChoice,
  replacePathRootPrefix,
  type UserAccountType,
  validateAccountPathInput,
} from "./accountMeta";
import { ACCOUNTS_QUERY_KEY } from "./queryKeys";

export type AccountCurrencyMode = "multi" | "pinned";

export interface UseAccountCreateFormArgs {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  existingPaths: readonly string[];
  baseCurrency: string;
  defaultAccountType: UserAccountType;
  initialPathPrefix?: string;
  onCreated?: (account: AccountListItem) => void;
}

export function useAccountCreateForm({
  open,
  onOpenChange,
  existingPaths,
  baseCurrency,
  defaultAccountType,
  initialPathPrefix,
  onCreated,
}: UseAccountCreateFormArgs) {
  const session = useSessionStore((state) => state.session);
  const pushToast = useUiStore((state) => state.pushToast);
  const pathInputRef = useRef<HTMLInputElement>(null);

  const [accountType, setAccountType] = useState<UserAccountType>(defaultAccountType);
  const [path, setPath] = useState("");
  const [isPlaceholder, setIsPlaceholder] = useState(false);
  const [currencyMode, setCurrencyMode] = useState<AccountCurrencyMode>("pinned");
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

  const clearFormError = () => setFormError(null);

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

  const handlePlaceholderChange = (checked: boolean) => {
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
  };

  const handleCurrencyModeChange = (nextMode: AccountCurrencyMode) => {
    setCurrencyMode(nextMode);
    if (nextMode === "pinned" && !currencyCode) {
      setCurrencyCode(baseCurrency);
    }
    setFormError(null);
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

  return {
    pathInputRef,
    accountType,
    setAccountType,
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
    setPath,
    setCurrencyCode,
    setDescription,
    setCashFlowActivity,
    setCashEquivalent,
    setShowOpeningBalance,
    setOpeningAmount,
    setOpeningDate,
    setOpeningCurrency,
    handleSelectAccountType,
    handlePathChange,
    handlePlaceholderChange,
    handleCurrencyModeChange,
    handlePrefixChipClick,
    handleSubmit,
  };
}

export type AccountCreateFormController = ReturnType<typeof useAccountCreateForm>;
