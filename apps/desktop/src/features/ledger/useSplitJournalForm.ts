import { type FormEvent, type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { ACCOUNTS_QUERY_KEY, RECONCILIATION_QUERY_KEY } from "@/features/accounts/queryKeys";
import {
  type AccountListItem,
  type CurrencyDef,
  commands,
  type LedgerEntryDetail_Serialize,
  type SplitLineInput_Serialize,
} from "@/lib/bindings";
import { toCurrencyComboboxOptions } from "@/lib/currencies";
import { getTodayIsoDate, isValidIsoDate } from "@/lib/dates";
import { formatFinncaError } from "@/lib/format";
import { formatMinorBigIntDecimal } from "@/lib/money";
import { queryClient } from "@/lib/queryClient";
import { REPORTS_QUERY_KEY } from "@/lib/queryKeys";
import { useSessionStore } from "@/stores/sessionStore";
import { useUiStore } from "@/stores/uiStore";
import { LEDGER_QUERY_KEY, ledgerEntryQueryKey, TAGS_QUERY_KEY } from "./queryKeys";
import type { SplitDraftLine } from "./SplitLinesGrid";
import { computeSplitCurrencyDeltas } from "./splitMath";

export interface SplitDraftSeed {
  nonce: number;
  entryDate: string;
  payee: string;
  description: string;
  referenceNo: string;
  tags: string[];
  lines: Array<{
    accountId: string;
    currencyCode: string;
    debitText: string;
    creditText: string;
    memo: string;
  }>;
}

export interface UseSplitJournalFormParams {
  accounts: readonly AccountListItem[];
  currencies: readonly CurrencyDef[];
  currencyByCode: ReadonlyMap<string, CurrencyDef>;
  baseCurrency: string;
  editingEntry?: LedgerEntryDetail_Serialize | null;
  initialDraft?: SplitDraftSeed | null;
  onDraftConsumed?: () => void;
  onSaved?: (entry: LedgerEntryDetail_Serialize) => void;
}

let lineKeySequence = 0;

function nextLineKey(): string {
  lineKeySequence += 1;
  return `split-line-${lineKeySequence}`;
}

function createBlankLine(defaultCurrency: string): SplitDraftLine {
  return {
    key: nextLineKey(),
    accountId: "",
    currencyCode: defaultCurrency,
    debitText: "",
    creditText: "",
    memo: "",
  };
}

function linesFromEntryDetail(entry: LedgerEntryDetail_Serialize): SplitDraftLine[] {
  return entry.postings.map((posting) => {
    const isDebit = posting.amountMinor > 0;
    const absMinor = isDebit ? BigInt(posting.amountMinor) : BigInt(-posting.amountMinor);
    const formatted = formatMinorBigIntDecimal(absMinor, posting.exponent);

    return {
      key: nextLineKey(),
      accountId: posting.accountId,
      currencyCode: posting.currencyCode,
      debitText: isDebit ? formatted : "",
      creditText: !isDebit ? formatted : "",
      memo: posting.memo,
    };
  });
}

export function useSplitJournalForm({
  accounts,
  currencies,
  currencyByCode,
  baseCurrency,
  editingEntry = null,
  initialDraft = null,
  onDraftConsumed,
  onSaved,
}: UseSplitJournalFormParams) {
  const session = useSessionStore((state) => state.session);
  const pushToast = useUiStore((state) => state.pushToast);

  const [entryDate, setEntryDate] = useState(getTodayIsoDate);
  const [payee, setPayee] = useState("");
  const [description, setDescription] = useState("");
  const [referenceNo, setReferenceNo] = useState("");
  const [entryTags, setEntryTags] = useState<string[]>([]);
  const [lines, setLines] = useState<SplitDraftLine[]>(() => [
    createBlankLine(baseCurrency),
    createBlankLine(baseCurrency),
  ]);
  const [formError, setFormError] = useState<string | null>(null);
  const [submittingMode, setSubmittingMode] = useState<"post" | "draft" | null>(null);

  const isSubmitting = submittingMode !== null;
  const isEditing = Boolean(editingEntry);
  const wasEditingRef = useRef(false);

  useEffect(() => {
    if (editingEntry) {
      wasEditingRef.current = true;
      setEntryDate(editingEntry.entryDate);
      setPayee(editingEntry.payee);
      setDescription(editingEntry.description);
      setReferenceNo(editingEntry.referenceNo);
      setEntryTags(editingEntry.tags.map((t) => t.name));
      const seededLines = linesFromEntryDetail(editingEntry);
      setLines(
        seededLines.length >= 2
          ? seededLines
          : [...seededLines, createBlankLine(baseCurrency)].slice(0, 2),
      );
      setFormError(null);
      return;
    }

    if (wasEditingRef.current) {
      wasEditingRef.current = false;
      setEntryDate(getTodayIsoDate());
      setPayee("");
      setDescription("");
      setReferenceNo("");
      setEntryTags([]);
      setLines([createBlankLine(baseCurrency), createBlankLine(baseCurrency)]);
      setFormError(null);
    }
  }, [editingEntry, baseCurrency]);

  useEffect(() => {
    if (!initialDraft || editingEntry) {
      return;
    }
    setEntryDate(initialDraft.entryDate);
    setPayee(initialDraft.payee);
    setDescription(initialDraft.description);
    setReferenceNo(initialDraft.referenceNo);
    setEntryTags(initialDraft.tags);
    const seeded = initialDraft.lines.map((item) => ({
      key: nextLineKey(),
      accountId: item.accountId,
      currencyCode: item.currencyCode,
      debitText: item.debitText,
      creditText: item.creditText,
      memo: item.memo,
    }));
    setLines(seeded.length >= 2 ? seeded : [...seeded, createBlankLine(baseCurrency)]);
    setFormError(null);
    onDraftConsumed?.();
  }, [initialDraft, editingEntry, baseCurrency, onDraftConsumed]);

  const pickerAccounts = useMemo(() => {
    const existingIds = new Set(accounts.map((account) => account.id));
    const extras: AccountListItem[] = [];
    if (editingEntry) {
      for (const posting of editingEntry.postings) {
        if (!existingIds.has(posting.accountId)) {
          existingIds.add(posting.accountId);
          extras.push({
            id: posting.accountId,
            path: posting.accountPath,
            accountType: posting.accountType,
            currencyCode: posting.currencyCode,
            description: posting.isSystemAccount ? "System FX clearing account" : "",
            isSystem: posting.isSystemAccount,
            isPlaceholder: false,
            cashFlowActivity: "Operating",
            isCashEquivalent: false,
            isArchived: false,
            childCount: 0,
            createdAt: editingEntry.createdAt,
            balances: [],
            rollupBalances: [],
            rollupBaseTotalMinor: null,
            postingCount: 1,
            lastActivityDate: editingEntry.entryDate,
          });
        }
      }
    }
    return extras.length > 0 ? [...accounts, ...extras] : accounts;
  }, [accounts, editingEntry]);

  const accountsById = useMemo(() => {
    const map = new Map<string, AccountListItem>();
    for (const account of pickerAccounts) {
      map.set(account.id, account);
    }
    return map;
  }, [pickerAccounts]);

  const currencyOptions = useMemo(() => toCurrencyComboboxOptions(currencies), [currencies]);

  const deltasResult = useMemo(
    () => computeSplitCurrencyDeltas(lines, currencyByCode),
    [lines, currencyByCode],
  );

  const allLinesComplete = useMemo(
    () =>
      lines.length >= 2 &&
      lines.every((line) => {
        const hasAccount = line.accountId.trim().length > 0;
        const hasCurrency = line.currencyCode.trim().length > 0;
        const hasDebit = line.debitText.trim().length > 0;
        const hasCredit = line.creditText.trim().length > 0;
        return hasAccount && hasCurrency && hasDebit !== hasCredit;
      }),
    [lines],
  );

  const canSubmit =
    deltasResult.allBalanced &&
    !deltasResult.hasParseError &&
    allLinesComplete &&
    isValidIsoDate(entryDate.trim()) &&
    !isSubmitting;

  const updateLine = (key: string, updater: (line: SplitDraftLine) => SplitDraftLine) => {
    setLines((prev) => prev.map((line) => (line.key === key ? updater(line) : line)));
    setFormError(null);
  };

  const handleAddLine = () => {
    const fallbackCurrency = lines[lines.length - 1]?.currencyCode || baseCurrency;
    setLines((prev) => [...prev, createBlankLine(fallbackCurrency)]);
  };

  const handleRemoveLine = (key: string) => {
    if (lines.length <= 2) {
      return;
    }
    setLines((prev) => prev.filter((line) => line.key !== key));
  };

  const submitSplit = async (saveAsDraft: boolean) => {
    if (!canSubmit) {
      return;
    }

    const payloadLines: SplitLineInput_Serialize[] = lines.map((line) => {
      const debit = line.debitText.trim();
      const credit = line.creditText.trim();
      return {
        accountId: line.accountId,
        currencyCode: line.currencyCode,
        debitExpression: debit.length > 0 ? debit : null,
        creditExpression: credit.length > 0 ? credit : null,
        memo: line.memo.trim(),
      };
    });

    setFormError(null);
    setSubmittingMode(saveAsDraft ? "draft" : "post");
    try {
      const trimmedDate = entryDate.trim();
      const trimmedRef = referenceNo.trim();

      if (editingEntry) {
        const result = await commands.updateEntry({
          id: editingEntry.id,
          entryDate: trimmedDate,
          description: description.trim(),
          payee: payee.trim(),
          referenceNo: trimmedRef,
          lines: payloadLines,
          tags: entryTags,
        });

        if (result.status === "error") {
          setFormError(formatFinncaError(result.error));
          return;
        }

        await Promise.all([
          queryClient.invalidateQueries({ queryKey: LEDGER_QUERY_KEY }),
          queryClient.invalidateQueries({ queryKey: ACCOUNTS_QUERY_KEY }),
          queryClient.invalidateQueries({ queryKey: RECONCILIATION_QUERY_KEY }),
          queryClient.invalidateQueries({ queryKey: REPORTS_QUERY_KEY }),
          queryClient.invalidateQueries({ queryKey: TAGS_QUERY_KEY }),
          queryClient.invalidateQueries({
            queryKey: ledgerEntryQueryKey(session?.vaultId, editingEntry.id),
          }),
        ]);

        pushToast({
          tone: "positive",
          title: "Journal entry updated",
          description: result.data.description || result.data.payee || result.data.entryDate,
        });

        onSaved?.(result.data);
        return;
      }

      const result = await commands.createSplitEntry({
        entryDate: trimmedDate,
        description: description.trim(),
        payee: payee.trim(),
        lines: payloadLines,
        tags: entryTags,
        saveAsDraft,
        referenceNo: trimmedRef.length > 0 ? trimmedRef : null,
        idempotencyKey: null,
      });

      if (result.status === "error") {
        setFormError(formatFinncaError(result.error));
        return;
      }

      await Promise.all([
        queryClient.invalidateQueries({ queryKey: LEDGER_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: ACCOUNTS_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: RECONCILIATION_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: REPORTS_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: TAGS_QUERY_KEY }),
      ]);

      pushToast({
        tone: "positive",
        title: saveAsDraft ? "Split draft saved" : "Split entry posted",
        description: result.data.description || result.data.payee || result.data.entryDate,
      });

      setPayee("");
      setDescription("");
      setReferenceNo("");
      setEntryTags([]);
      setLines([createBlankLine(baseCurrency), createBlankLine(baseCurrency)]);
      onSaved?.(result.data);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Failed to save split journal entry.");
    } finally {
      setSubmittingMode(null);
    }
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void submitSplit(false);
  };

  const handleFormKeyDown = (event: KeyboardEvent<HTMLFormElement>) => {
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
      event.preventDefault();
      if (canSubmit) {
        void submitSplit(false);
      }
    }
  };

  return {
    entryDate,
    setEntryDate,
    payee,
    setPayee,
    description,
    setDescription,
    referenceNo,
    setReferenceNo,
    entryTags,
    setEntryTags,
    lines,
    formError,
    setFormError,
    submittingMode,
    isSubmitting,
    isEditing,
    pickerAccounts,
    accountsById,
    currencyOptions,
    deltasResult,
    canSubmit,
    updateLine,
    handleAddLine,
    handleRemoveLine,
    submitSplit,
    handleSubmit,
    handleFormKeyDown,
  };
}
