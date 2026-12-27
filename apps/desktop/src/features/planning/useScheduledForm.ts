import { type FormEvent, useEffect, useMemo, useState } from "react";
import { QUICK_ENTRY_KIND_ACCOUNT_TYPES } from "@/features/ledger/QuickInputBar";
import { TAGS_QUERY_KEY } from "@/features/ledger/queryKeys";
import { useAmountExpression } from "@/hooks/useAmountExpression";
import {
  type AccountListItem,
  type CurrencyDef,
  commands,
  type QuickEntryKind,
  type RecurrenceFrequency,
  type ScheduledEntryItem,
} from "@/lib/bindings";
import { toCurrencyComboboxOptions } from "@/lib/currencies";
import { getTodayIsoDate, isValidIsoDate } from "@/lib/dates";
import { formatFinncaError } from "@/lib/format";
import { queryClient } from "@/lib/queryClient";
import { useUiStore } from "@/stores/uiStore";
import { PLANNING_QUERY_KEY } from "./queryKeys";

export interface UseScheduledFormArgs {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  editingScheduled: ScheduledEntryItem | null;
  initialNextDueDate: string | null;
  accounts: readonly AccountListItem[];
  currencies: readonly CurrencyDef[];
  baseCurrency: string;
  onSaved?: (item: ScheduledEntryItem) => void;
}

export function useScheduledForm({
  open,
  onOpenChange,
  editingScheduled,
  initialNextDueDate,
  accounts,
  currencies,
  baseCurrency,
  onSaved,
}: UseScheduledFormArgs) {
  const pushToast = useUiStore((state) => state.pushToast);

  const [title, setTitle] = useState("");
  const [frequency, setFrequency] = useState<RecurrenceFrequency>("Monthly");
  const [nextDueDate, setNextDueDate] = useState(getTodayIsoDate);
  const [anchorDayText, setAnchorDayText] = useState("");
  const [endDate, setEndDate] = useState("");
  const [kind, setKind] = useState<QuickEntryKind>("Expense");
  const [payee, setPayee] = useState("");
  const [description, setDescription] = useState("");
  const [fromAccountId, setFromAccountId] = useState("");
  const [toAccountId, setToAccountId] = useState("");
  const [amountExpression, setAmountExpression] = useState("");
  const [currencyOverride, setCurrencyOverride] = useState<string | null>(null);
  const [entryTags, setEntryTags] = useState<string[]>([]);
  const [autoPost, setAutoPost] = useState(false);
  const [isActive, setIsActive] = useState(true);
  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const accountsById = useMemo(() => {
    const map = new Map<string, AccountListItem>();
    for (const account of accounts) {
      map.set(account.id, account);
    }
    return map;
  }, [accounts]);

  const currencyByCode = useMemo(() => {
    const map = new Map<string, CurrencyDef>();
    for (const currency of currencies) {
      map.set(currency.code, currency);
    }
    return map;
  }, [currencies]);

  const currencyOptions = useMemo(() => toCurrencyComboboxOptions(currencies), [currencies]);

  useEffect(() => {
    if (!open) {
      return;
    }
    if (editingScheduled) {
      setTitle(editingScheduled.title);
      setFrequency(editingScheduled.frequency);
      setNextDueDate(editingScheduled.nextDueDate);
      setAnchorDayText(
        editingScheduled.anchorDay !== null ? String(editingScheduled.anchorDay) : "",
      );
      setEndDate(editingScheduled.endDate ?? "");
      setKind(editingScheduled.template.kind);
      setPayee(editingScheduled.template.payee);
      setDescription(editingScheduled.template.description);
      setFromAccountId(editingScheduled.template.fromAccountId);
      setToAccountId(editingScheduled.template.toAccountId);
      setAmountExpression(editingScheduled.template.amountExpression);
      setCurrencyOverride(editingScheduled.template.currencyCode ?? null);
      setEntryTags(editingScheduled.template.tags);
      setAutoPost(editingScheduled.autoPost);
      setIsActive(editingScheduled.isActive);
    } else {
      setTitle("");
      setFrequency("Monthly");
      setNextDueDate(initialNextDueDate ?? getTodayIsoDate());
      setAnchorDayText("");
      setEndDate("");
      setKind("Expense");
      setPayee("");
      setDescription("");
      setFromAccountId("");
      setToAccountId("");
      setAmountExpression("");
      setCurrencyOverride(null);
      setEntryTags([]);
      setAutoPost(false);
      setIsActive(true);
    }
    setFormError(null);
  }, [open, editingScheduled, initialNextDueDate]);

  const fromAccount = fromAccountId ? accountsById.get(fromAccountId) : undefined;
  const toAccount = toAccountId ? accountsById.get(toAccountId) : undefined;
  const fromCurrencyCode = fromAccount?.currencyCode ?? null;
  const toCurrencyCode = toAccount?.currencyCode ?? null;
  const hasCurrencyMismatch =
    fromCurrencyCode !== null && toCurrencyCode !== null && fromCurrencyCode !== toCurrencyCode;
  const lockedCurrencyCode = hasCurrencyMismatch
    ? fromCurrencyCode
    : (fromCurrencyCode ?? toCurrencyCode);
  const isCurrencyLocked = lockedCurrencyCode !== null;
  const resolvedCurrencyCode = lockedCurrencyCode ?? currencyOverride ?? baseCurrency;
  const currencyMismatchMessage = hasCurrencyMismatch
    ? `Scheduled entries require matching account currencies (${fromCurrencyCode} ≠ ${toCurrencyCode}).`
    : null;
  const resolvedCurrency = currencyByCode.get(resolvedCurrencyCode);
  const resolvedExponent = resolvedCurrency?.exponent ?? 2;
  const resolvedSymbol = resolvedCurrency?.symbol ?? resolvedCurrencyCode;

  const [evalPreview] = useAmountExpression(amountExpression, resolvedExponent, resolvedSymbol, {
    enabled: open,
    evaluatePlainDecimals: false,
  });

  const supportsAnchorDay =
    frequency === "Monthly" || frequency === "Quarterly" || frequency === "Yearly";

  const clearFormError = () => setFormError(null);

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
      setCurrencyOverride(null);
    }
  };

  const handleFromAccountChange = (nextId: string) => {
    const nextAccount = accountsById.get(nextId);
    setFromAccountId(nextId);
    if (nextAccount?.currencyCode) {
      setCurrencyOverride(null);
    }
    setFormError(null);
  };

  const handleToAccountChange = (nextId: string) => {
    const nextAccount = accountsById.get(nextId);
    setToAccountId(nextId);
    if (nextAccount?.currencyCode) {
      setCurrencyOverride(null);
    }
    setFormError(null);
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmedTitle = title.trim();
    const trimmedDueDate = nextDueDate.trim();
    const trimmedAmount = amountExpression.trim();

    if (trimmedTitle.length === 0) {
      setFormError("Schedule title is required.");
      return;
    }
    if (!isValidIsoDate(trimmedDueDate)) {
      setFormError("Next due date must be a valid YYYY-MM-DD calendar date.");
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
    if (currencyMismatchMessage) {
      setFormError(currencyMismatchMessage);
      return;
    }
    if (trimmedAmount.length === 0) {
      setFormError("Enter a positive amount or arithmetic expression.");
      return;
    }
    const trimmedEndDate = endDate.trim();
    if (trimmedEndDate.length > 0) {
      if (!isValidIsoDate(trimmedEndDate)) {
        setFormError("End date must be a valid YYYY-MM-DD calendar date.");
        return;
      }
      if (trimmedEndDate < trimmedDueDate) {
        setFormError("End date cannot be earlier than the next due date.");
        return;
      }
    }
    let parsedAnchorDay: number | null = null;
    if (supportsAnchorDay && anchorDayText.trim().length > 0) {
      const parsed = Number(anchorDayText.trim());
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 31) {
        setFormError("Anchor day must be an integer between 1 and 31.");
        return;
      }
      parsedAnchorDay = parsed;
    }

    setFormError(null);
    setIsSubmitting(true);
    try {
      const result = await commands.upsertScheduled({
        id: editingScheduled?.id ?? null,
        title: trimmedTitle,
        frequency,
        nextDueDate: trimmedDueDate,
        template: {
          kind,
          payee: payee.trim(),
          description: description.trim(),
          fromAccountId,
          toAccountId,
          amountExpression: trimmedAmount,
          currencyCode: resolvedCurrencyCode,
          tags: entryTags,
        },
        autoPost,
        isActive,
        anchorDay: parsedAnchorDay,
        endDate: trimmedEndDate.length > 0 ? trimmedEndDate : null,
      });

      if (result.status === "error") {
        setFormError(formatFinncaError(result.error));
        return;
      }

      await Promise.all([
        queryClient.invalidateQueries({ queryKey: PLANNING_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: TAGS_QUERY_KEY }),
      ]);

      pushToast({
        tone: "positive",
        title: editingScheduled ? "Schedule updated" : "Schedule created",
        description: `${result.data.title} · Next due ${result.data.nextDueDate}`,
      });

      onSaved?.(result.data);
      onOpenChange(false);
    } catch (error) {
      setFormError(error instanceof Error ? error.message : "Failed to save scheduled entry.");
    } finally {
      setIsSubmitting(false);
    }
  };

  const kindTypes = QUICK_ENTRY_KIND_ACCOUNT_TYPES[kind];

  return {
    title,
    setTitle,
    frequency,
    setFrequency,
    nextDueDate,
    setNextDueDate,
    anchorDayText,
    setAnchorDayText,
    endDate,
    setEndDate,
    kind,
    payee,
    setPayee,
    description,
    setDescription,
    fromAccountId,
    toAccountId,
    amountExpression,
    setAmountExpression,
    currencyOverride,
    setCurrencyOverride,
    entryTags,
    setEntryTags,
    autoPost,
    setAutoPost,
    isActive,
    setIsActive,
    formError,
    isSubmitting,
    accountsById,
    currencyOptions,
    evalPreview,
    kindTypes,
    supportsAnchorDay,
    currencyMismatchMessage,
    resolvedCurrencyCode,
    isCurrencyLocked,
    hasCurrencyMismatch,
    clearFormError,
    handleKindChange,
    handleFromAccountChange,
    handleToAccountChange,
    handleSubmit,
  };
}

export type ScheduledFormController = ReturnType<typeof useScheduledForm>;
