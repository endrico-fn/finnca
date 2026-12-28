import { useQuery } from "@tanstack/react-query";
import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { LEDGER_QUERY_KEY } from "@/features/ledger/queryKeys";
import { useVaultSettings } from "@/hooks/useVaultQueries";
import { expectOk } from "@/lib/api";
import { commands, type ReconciliationRecord } from "@/lib/bindings";
import { getTodayIsoDate, isValidIsoDate } from "@/lib/dates";
import { formatFinncaError } from "@/lib/format";
import { parseSignedDecimalToMinorBigInt } from "@/lib/money";
import { queryClient } from "@/lib/queryClient";
import { useSessionStore } from "@/stores/sessionStore";
import { useUiStore } from "@/stores/uiStore";
import {
  ACCOUNTS_QUERY_KEY,
  RECONCILIATION_QUERY_KEY,
  reconciliationHistoryQueryKey,
  reconciliationSessionQueryKey,
} from "./queryKeys";

export type ReconcileTab = "reconcile" | "history";

const PLAIN_SIGNED_DECIMAL_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;
const EVAL_DEBOUNCE_MS = 120;

export function useReconcileModal(
  open: boolean,
  accountId: string | null,
  onOpenChange: (open: boolean) => void,
) {
  const session = useSessionStore((state) => state.session);
  const pushToast = useUiStore((state) => state.pushToast);

  const vaultId = session?.vaultId;
  const evalSeqRef = useRef(0);
  const seededSessionKeyRef = useRef<string | null>(null);

  const [activeTab, setActiveTab] = useState<ReconcileTab>("reconcile");
  const [statementDate, setStatementDate] = useState(getTodayIsoDate);
  const [statementBalanceText, setStatementBalanceText] = useState("");
  const [evaluatedBalance, setEvaluatedBalance] = useState<{
    expression: string;
    minor: bigint | null;
    error: string | null;
  } | null>(null);
  const [selectedPostingIds, setSelectedPostingIds] = useState<Set<string>>(() => new Set());
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [pendingUndoId, setPendingUndoId] = useState<string | null>(null);

  const settingsQuery = useVaultSettings();
  const accountingPolicy =
    settingsQuery.data?.accountingPolicy ??
    session?.settings?.accountingPolicy ??
    "FlexiblePersonal";

  const sessionQuery = useQuery({
    queryKey: reconciliationSessionQueryKey(vaultId, accountId ?? ""),
    enabled: Boolean(open && accountId),
    queryFn: async () => {
      if (!accountId) {
        throw new Error("Missing account identifier.");
      }
      return expectOk(await commands.getReconciliationSession(accountId));
    },
  });

  const historyQuery = useQuery({
    queryKey: reconciliationHistoryQueryKey(vaultId, accountId ?? ""),
    enabled: Boolean(open && accountId),
    queryFn: async () => {
      if (!accountId) {
        throw new Error("Missing account identifier.");
      }
      return expectOk(await commands.listReconciliations(accountId));
    },
  });

  const recSession = sessionQuery.data;
  const historyRecords = historyQuery.data ?? [];

  const resetTarget = `${open ? "open" : "closed"}:${accountId ?? ""}`;
  useEffect(() => {
    if (!resetTarget) {
      return;
    }
    seededSessionKeyRef.current = null;
    setActiveTab("reconcile");
    setStatementDate(getTodayIsoDate());
    setStatementBalanceText("");
    setEvaluatedBalance(null);
    setSelectedPostingIds(new Set());
    setSubmitError(null);
  }, [resetTarget]);

  const validStatementDate = isValidIsoDate(statementDate.trim()) ? statementDate.trim() : null;
  const candidatePostings = useMemo(() => {
    const all = recSession?.candidatePostings ?? [];
    if (!validStatementDate) {
      return all;
    }
    return all.filter((posting) => posting.entryDate <= validStatementDate);
  }, [recSession, validStatementDate]);

  useEffect(() => {
    if (!open || !recSession) {
      return;
    }
    const sessionKey = `${vaultId ?? ""}:${recSession.accountId}:${recSession.lastReconciledDate ?? ""}:${recSession.candidatePostings.length}`;
    if (seededSessionKeyRef.current === sessionKey) {
      return;
    }
    seededSessionKeyRef.current = sessionKey;
    const preselected = new Set<string>();
    for (const posting of recSession.candidatePostings) {
      if (
        posting.reconcileState === "Cleared" &&
        (!validStatementDate || posting.entryDate <= validStatementDate)
      ) {
        preselected.add(posting.postingId);
      }
    }
    setSelectedPostingIds(preselected);
  }, [open, recSession, vaultId, validStatementDate]);

  useEffect(() => {
    if (!validStatementDate || !recSession) {
      return;
    }
    const allowed = new Set(candidatePostings.map((p) => p.postingId));
    setSelectedPostingIds((prev) => {
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (allowed.has(id)) {
          next.add(id);
        } else {
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [validStatementDate, recSession, candidatePostings]);

  const exponent = recSession?.exponent ?? 2;
  const symbol = recSession?.symbol ?? "";

  const directParsedBalanceMinor = useMemo(() => {
    const trimmed = statementBalanceText.trim();
    if (trimmed.length === 0 || !PLAIN_SIGNED_DECIMAL_RE.test(trimmed)) {
      return null;
    }
    return parseSignedDecimalToMinorBigInt(trimmed, exponent);
  }, [statementBalanceText, exponent]);

  useEffect(() => {
    const trimmed = statementBalanceText.trim();
    if (!open || trimmed.length === 0 || PLAIN_SIGNED_DECIMAL_RE.test(trimmed)) {
      evalSeqRef.current += 1;
      setEvaluatedBalance(null);
      return;
    }

    const requestId = ++evalSeqRef.current;
    const timer = window.setTimeout(() => {
      void commands
        .evaluateAmountExpression(trimmed, exponent)
        .then((result) => {
          if (requestId !== evalSeqRef.current) {
            return;
          }
          if (result.status === "ok") {
            setEvaluatedBalance({
              expression: trimmed,
              minor: BigInt(result.data.amountMinor),
              error: null,
            });
          } else {
            setEvaluatedBalance({
              expression: trimmed,
              minor: null,
              error: formatFinncaError(result.error),
            });
          }
        })
        .catch(() => {
          if (requestId === evalSeqRef.current) {
            setEvaluatedBalance(null);
          }
        });
    }, EVAL_DEBOUNCE_MS);

    return () => {
      window.clearTimeout(timer);
    };
  }, [open, statementBalanceText, exponent]);

  const resolvedStatementBalanceMinor = useMemo(() => {
    const trimmed = statementBalanceText.trim();
    if (trimmed.length === 0) {
      return null;
    }
    if (directParsedBalanceMinor !== null) {
      return directParsedBalanceMinor;
    }
    if (evaluatedBalance && evaluatedBalance.expression === trimmed) {
      return evaluatedBalance.minor;
    }
    return null;
  }, [statementBalanceText, directParsedBalanceMinor, evaluatedBalance]);

  const selectedPostingsSumMinor = useMemo(() => {
    let sum = 0n;
    for (const posting of candidatePostings) {
      if (selectedPostingIds.has(posting.postingId)) {
        sum += BigInt(posting.amountMinor);
      }
    }
    return sum;
  }, [candidatePostings, selectedPostingIds]);

  const lastReconciledBalanceMinor = recSession
    ? BigInt(recSession.lastReconciledBalanceMinor)
    : 0n;
  const selectedTotalMinor = lastReconciledBalanceMinor + selectedPostingsSumMinor;
  const differenceMinor =
    resolvedStatementBalanceMinor !== null
      ? selectedTotalMinor - resolvedStatementBalanceMinor
      : null;

  const isBalanced = differenceMinor === 0n;
  const allCandidatesSelected =
    candidatePostings.length > 0 &&
    candidatePostings.every((posting) => selectedPostingIds.has(posting.postingId));

  const togglePosting = (postingId: string) => {
    setSelectedPostingIds((prev) => {
      const next = new Set(prev);
      if (next.has(postingId)) {
        next.delete(postingId);
      } else {
        next.add(postingId);
      }
      return next;
    });
    setSubmitError(null);
  };

  const handleToggleAll = () => {
    if (allCandidatesSelected) {
      setSelectedPostingIds(new Set());
    } else {
      setSelectedPostingIds(new Set(candidatePostings.map((p) => p.postingId)));
    }
    setSubmitError(null);
  };

  const statementDateNotIncreasing = Boolean(
    validStatementDate &&
      recSession?.lastReconciledDate &&
      validStatementDate <= recSession.lastReconciledDate,
  );

  const canComplete =
    Boolean(recSession) &&
    Boolean(validStatementDate) &&
    !statementDateNotIncreasing &&
    resolvedStatementBalanceMinor !== null &&
    isBalanced &&
    !isSubmitting;

  const handleComplete = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!accountId || !recSession) {
      return;
    }

    const trimmedDate = statementDate.trim();
    const trimmedBalance = statementBalanceText.trim();

    if (!isValidIsoDate(trimmedDate)) {
      setSubmitError("Statement date must be a valid YYYY-MM-DD date.");
      return;
    }
    if (recSession.lastReconciledDate && trimmedDate <= recSession.lastReconciledDate) {
      setSubmitError(
        `Statement date must be later than the last reconciled statement (${recSession.lastReconciledDate}).`,
      );
      return;
    }
    if (trimmedBalance.length === 0 || resolvedStatementBalanceMinor === null) {
      setSubmitError("Enter a valid statement ending balance.");
      return;
    }
    if (!isBalanced) {
      setSubmitError("Selected total must exactly match the statement ending balance (Δ 0.00).");
      return;
    }

    setSubmitError(null);
    setIsSubmitting(true);
    try {
      const result = await commands.completeReconciliation({
        accountId,
        statementDate: trimmedDate,
        statementBalanceExpression: trimmedBalance,
        postingIds: Array.from(selectedPostingIds),
      });

      if (result.status === "error") {
        setSubmitError(formatFinncaError(result.error));
        return;
      }

      await Promise.all([
        queryClient.invalidateQueries({ queryKey: RECONCILIATION_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: ACCOUNTS_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: LEDGER_QUERY_KEY }),
      ]);

      pushToast({
        tone: "positive",
        title: "Statement reconciled",
        description: `${recSession.accountPath} · ${result.data.postingCount} posting(s) locked through ${result.data.statementDate}`,
      });

      onOpenChange(false);
    } catch (error) {
      setSubmitError(error instanceof Error ? error.message : "Failed to complete reconciliation.");
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleUndoReconciliation = async (record: ReconciliationRecord) => {
    setSubmitError(null);
    setPendingUndoId(record.id);
    try {
      const result = await commands.undoReconciliation(record.id, accountId);
      if (result.status === "error") {
        setSubmitError(formatFinncaError(result.error));
        return;
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: RECONCILIATION_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: ACCOUNTS_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: LEDGER_QUERY_KEY }),
      ]);
      pushToast({
        tone: "positive",
        title: "Reconciliation undone",
        description: `Unlocked ${result.data} posting(s) from statement ${record.statementDate}.`,
      });
    } catch (error) {
      setSubmitError(error instanceof Error ? error.message : "Failed to undo reconciliation.");
    } finally {
      setPendingUndoId(null);
    }
  };

  return {
    activeTab,
    setActiveTab,
    statementDate,
    setStatementDate,
    statementBalanceText,
    setStatementBalanceText,
    evaluatedBalance,
    selectedPostingIds,
    submitError,
    setSubmitError,
    isSubmitting,
    pendingUndoId,
    accountingPolicy,
    sessionQuery,
    historyQuery,
    recSession,
    historyRecords,
    candidatePostings,
    exponent,
    symbol,
    selectedTotalMinor,
    differenceMinor,
    isBalanced,
    allCandidatesSelected,
    canComplete,
    togglePosting,
    handleToggleAll,
    handleComplete,
    handleUndoReconciliation,
  };
}
