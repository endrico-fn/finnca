import {
  type FormEvent,
  type KeyboardEvent,
  type RefObject,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import { ACCOUNTS_QUERY_KEY } from "@/features/accounts/queryKeys";
import { useAmountExpression } from "@/hooks/useAmountExpression";
import {
  type AccountListItem,
  type AccountType,
  type CurrencyDef,
  commands,
  type LedgerEntryDetail_Serialize,
  type QuickEntryKind,
} from "@/lib/bindings";
import { getTodayIsoDate, isValidIsoDate } from "@/lib/dates";
import { formatFinncaError } from "@/lib/format";
import { queryClient } from "@/lib/queryClient";
import { useUiStore } from "@/stores/uiStore";
import type { QuickDraftSeed } from "./QuickInputBar";
import { LEDGER_QUERY_KEY, TAGS_QUERY_KEY } from "./queryKeys";

export const QUICK_ENTRY_KIND_ACCOUNT_TYPES: Record<
  QuickEntryKind,
  { from: readonly AccountType[]; to: readonly AccountType[] }
> = {
  Expense: {
    from: ["Asset", "Liability"],
    to: ["Expense"],
  },
  Income: {
    from: ["Income"],
    to: ["Asset", "Liability"],
  },
  Transfer: {
    from: ["Asset", "Liability", "Equity"],
    to: ["Asset", "Liability", "Equity"],
  },
};

export interface UseQuickEntryFormParams {
  accounts: readonly AccountListItem[];
  currencyByCode: ReadonlyMap<string, CurrencyDef>;
  baseCurrency: string;
  focusNonce: number;
  initialDraft: QuickDraftSeed | null;
  payeeInputRef: RefObject<HTMLInputElement | null>;
  onDraftConsumed?: () => void;
  onSaved?: (entry: LedgerEntryDetail_Serialize) => void;
}

export function useQuickEntryForm({
  accounts,
  currencyByCode,
  baseCurrency,
  focusNonce,
  initialDraft,
  payeeInputRef,
  onDraftConsumed,
  onSaved,
}: UseQuickEntryFormParams) {
  const pushToast = useUiStore((state) => state.pushToast);

  const [kind, setKind] = useState<QuickEntryKind>("Expense");
  const [entryDate, setEntryDate] = useState(getTodayIsoDate);
  const [payee, setPayee] = useState("");
  const [description, setDescription] = useState("");
  const [fromAccountId, setFromAccountId] = useState("");
  const [toAccountId, setToAccountId] = useState("");
  const [amountExpression, setAmountExpression] = useState("");
  const [currencyOverride, setCurrencyOverride] = useState<string | null>(null);
  const [targetAmountExpression, setTargetAmountExpression] = useState("");
  const [fxRateDecimal, setFxRateDecimal] = useState("");
  const [entryTags, setEntryTags] = useState<string[]>([]);
  const [formError, setFormError] = useState<string | null>(null);
  const [submittingMode, setSubmittingMode] = useState<"post" | "draft" | null>(null);
  const isSubmitting = submittingMode !== null;

  useEffect(() => {
    if (focusNonce > 0) {
      payeeInputRef.current?.focus();
    }
  }, [focusNonce, payeeInputRef]);

  useEffect(() => {
    if (!initialDraft) {
      return;
    }
    setKind(initialDraft.kind);
    setEntryDate(initialDraft.entryDate);
    setPayee(initialDraft.payee);
    setDescription(initialDraft.description);
    setFromAccountId(initialDraft.fromAccountId);
    setToAccountId(initialDraft.toAccountId);
    setAmountExpression(initialDraft.amountExpression);
    setCurrencyOverride(initialDraft.currencyCode);
    setTargetAmountExpression(initialDraft.targetAmountExpression);
    setFxRateDecimal(initialDraft.fxRateDecimal);
    setEntryTags(initialDraft.tags);
    setFormError(null);
    onDraftConsumed?.();
  }, [initialDraft, onDraftConsumed]);

  const accountsById = useMemo(() => {
    const map = new Map<string, AccountListItem>();
    for (const account of accounts) {
      map.set(account.id, account);
    }
    return map;
  }, [accounts]);

  const fromAccount = fromAccountId ? accountsById.get(fromAccountId) : undefined;
  const toAccount = toAccountId ? accountsById.get(toAccountId) : undefined;

  const isFromCurrencyLocked = Boolean(fromAccount?.currencyCode);
  const resolvedSourceCurrency =
    fromAccount?.currencyCode ?? currencyOverride ?? toAccount?.currencyCode ?? baseCurrency;
  const resolvedTargetCurrency = toAccount?.currencyCode ?? resolvedSourceCurrency;

  const sourceCurrencyDef = currencyByCode.get(resolvedSourceCurrency);
  const sourceExponent = sourceCurrencyDef?.exponent ?? 2;
  const sourceSymbol = sourceCurrencyDef?.symbol ?? resolvedSourceCurrency;

  const isCrossCurrency = Boolean(
    fromAccount && toAccount && resolvedSourceCurrency !== resolvedTargetCurrency,
  );

  const [evalPreview, clearEvalPreview] = useAmountExpression(
    amountExpression,
    sourceExponent,
    sourceSymbol,
  );

  const handleKindChange = (nextKindValue: string) => {
    const nextKind = nextKindValue as QuickEntryKind;
    setKind(nextKind);
    setFormError(null);

    const allowed = QUICK_ENTRY_KIND_ACCOUNT_TYPES[nextKind];
    if (fromAccount && !allowed.from.includes(fromAccount.accountType)) {
      setFromAccountId("");
      setCurrencyOverride(null);
    }
    if (toAccount && !allowed.to.includes(toAccount.accountType)) {
      setToAccountId("");
    }
  };

  const resetTransientFields = useCallback(() => {
    setPayee("");
    setDescription("");
    setAmountExpression("");
    setTargetAmountExpression("");
    setFxRateDecimal("");
    setEntryTags([]);
    clearEvalPreview();
    setFormError(null);
  }, [clearEvalPreview]);

  const submitQuickEntry = useCallback(
    async (saveAsDraft: boolean) => {
      const trimmedDate = entryDate.trim();
      const trimmedAmount = amountExpression.trim();

      if (!isValidIsoDate(trimmedDate)) {
        setFormError("Date must be a valid YYYY-MM-DD calendar date.");
        return;
      }
      if (!fromAccountId || !toAccountId) {
        setFormError("Select both From and To accounts.");
        return;
      }
      if (fromAccountId === toAccountId) {
        setFormError("From and To accounts must be different.");
        return;
      }
      if (trimmedAmount.length === 0) {
        setFormError("Enter an amount or arithmetic expression.");
        return;
      }

      const trimmedTarget = targetAmountExpression.trim();
      const trimmedFxRate = fxRateDecimal.trim();
      if (isCrossCurrency && trimmedTarget.length === 0 && trimmedFxRate.length === 0) {
        setFormError(
          `Cross-currency entry (${resolvedSourceCurrency} → ${resolvedTargetCurrency}) requires Target Amount or FX Rate.`,
        );
        return;
      }

      setFormError(null);
      setSubmittingMode(saveAsDraft ? "draft" : "post");
      try {
        const result = await commands.createQuickEntry({
          kind,
          entryDate: trimmedDate,
          description: description.trim(),
          payee: payee.trim(),
          fromAccountId,
          toAccountId,
          amountExpression: trimmedAmount,
          currencyCode: isFromCurrencyLocked ? null : resolvedSourceCurrency,
          targetAmountExpression:
            isCrossCurrency && trimmedTarget.length > 0 ? trimmedTarget : null,
          fxRateDecimal:
            isCrossCurrency && trimmedTarget.length === 0 && trimmedFxRate.length > 0
              ? trimmedFxRate
              : null,
          tags: entryTags,
          saveAsDraft,
          referenceNo: null,
          idempotencyKey: null,
        });

        if (result.status === "error") {
          setFormError(formatFinncaError(result.error));
          return;
        }

        await Promise.all([
          queryClient.invalidateQueries({ queryKey: LEDGER_QUERY_KEY }),
          queryClient.invalidateQueries({ queryKey: ACCOUNTS_QUERY_KEY }),
          queryClient.invalidateQueries({ queryKey: TAGS_QUERY_KEY }),
        ]);

        pushToast({
          tone: "positive",
          title: saveAsDraft ? "Draft entry saved" : "Journal entry posted",
          description: result.data.description || result.data.payee || result.data.entryDate,
        });

        resetTransientFields();
        onSaved?.(result.data);
      } catch (err) {
        setFormError(err instanceof Error ? err.message : "Failed to save journal entry.");
      } finally {
        setSubmittingMode(null);
      }
    },
    [
      amountExpression,
      description,
      entryDate,
      entryTags,
      fromAccountId,
      fxRateDecimal,
      isCrossCurrency,
      isFromCurrencyLocked,
      kind,
      onSaved,
      payee,
      pushToast,
      resetTransientFields,
      resolvedSourceCurrency,
      resolvedTargetCurrency,
      targetAmountExpression,
      toAccountId,
    ],
  );

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void submitQuickEntry(false);
  };

  const handleFormKeyDown = (event: KeyboardEvent<HTMLFormElement>) => {
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
      event.preventDefault();
      if (!isSubmitting) {
        void submitQuickEntry(false);
      }
    }
  };

  return {
    kind,
    entryDate,
    setEntryDate,
    payee,
    setPayee,
    description,
    setDescription,
    fromAccountId,
    setFromAccountId,
    toAccountId,
    setToAccountId,
    amountExpression,
    setAmountExpression,
    setCurrencyOverride,
    targetAmountExpression,
    setTargetAmountExpression,
    fxRateDecimal,
    setFxRateDecimal,
    entryTags,
    setEntryTags,
    formError,
    setFormError,
    isSubmitting,
    submittingMode,
    accountsById,
    isFromCurrencyLocked,
    resolvedSourceCurrency,
    resolvedTargetCurrency,
    isCrossCurrency,
    evalPreview,
    handleKindChange,
    submitQuickEntry,
    handleSubmit,
    handleFormKeyDown,
  };
}
