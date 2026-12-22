import { useQuery } from "@tanstack/react-query";
import { CheckCircle2, History, Scale } from "lucide-react";
import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import {
  AccountPathDisplay,
  AlertBanner,
  Badge,
  Button,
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
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@/components/ui";
import { LEDGER_QUERY_KEY } from "@/features/ledger/queryKeys";
import { commands, type ReconciliationRecord } from "@/lib/bindings";
import { getTodayIsoDate, isValidIsoDate } from "@/lib/dates";
import { formatFinncaError, formatMinorMoney } from "@/lib/format";
import {
  formatMinorBigIntDecimal,
  formatMinorBigIntMoney,
  PRIVACY_MASK,
  parseSignedDecimalToMinorBigInt,
} from "@/lib/money";
import { queryClient } from "@/lib/queryClient";
import { useSessionStore } from "@/stores/sessionStore";
import { useUiStore } from "@/stores/uiStore";
import {
  ACCOUNTS_QUERY_KEY,
  RECONCILIATION_QUERY_KEY,
  reconciliationHistoryQueryKey,
  reconciliationSessionQueryKey,
} from "./queryKeys";
import { ReconcileCandidatesList } from "./ReconcileCandidatesList";
import { ReconcileHistoryTable } from "./ReconcileHistoryTable";

export interface ReconcileStatementModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  accountId: string | null;
}

type ReconcileTab = "reconcile" | "history";

const PLAIN_SIGNED_DECIMAL_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;
const EVAL_DEBOUNCE_MS = 120;

export function ReconcileStatementModal({
  open,
  onOpenChange,
  accountId,
}: ReconcileStatementModalProps) {
  const session = useSessionStore((state) => state.session);
  const privacyMode = useUiStore((state) => state.privacyMode);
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

  const accountingPolicy = session?.settings?.accountingPolicy ?? "FlexiblePersonal";

  const sessionQuery = useQuery({
    queryKey: reconciliationSessionQueryKey(vaultId, accountId ?? ""),
    enabled: Boolean(open && accountId),
    queryFn: async () => {
      if (!accountId) {
        throw new Error("Missing account identifier.");
      }
      const result = await commands.getReconciliationSession(accountId);
      if (result.status === "error") {
        throw new Error(formatFinncaError(result.error));
      }
      return result.data;
    },
  });

  const historyQuery = useQuery({
    queryKey: reconciliationHistoryQueryKey(vaultId, accountId ?? ""),
    enabled: Boolean(open && accountId),
    queryFn: async () => {
      if (!accountId) {
        throw new Error("Missing account identifier.");
      }
      const result = await commands.listReconciliations(accountId);
      if (result.status === "error") {
        throw new Error(formatFinncaError(result.error));
      }
      return result.data;
    },
  });

  const recSession = sessionQuery.data;
  const historyRecords = historyQuery.data ?? [];

  useEffect(() => {
    if (!open) {
      seededSessionKeyRef.current = null;
      setActiveTab("reconcile");
      setStatementDate(getTodayIsoDate());
      setStatementBalanceText("");
      setEvaluatedBalance(null);
      setSelectedPostingIds(new Set());
      setSubmitError(null);
      return;
    }
  }, [open]);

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
      if (posting.reconcileState === "Cleared") {
        preselected.add(posting.postingId);
      }
    }
    setSelectedPostingIds(preselected);
  }, [open, recSession, vaultId]);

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
    if (!recSession) {
      return 0n;
    }
    let sum = 0n;
    for (const posting of recSession.candidatePostings) {
      if (selectedPostingIds.has(posting.postingId)) {
        sum += BigInt(posting.amountMinor);
      }
    }
    return sum;
  }, [recSession, selectedPostingIds]);

  const lastReconciledBalanceMinor = recSession
    ? BigInt(recSession.lastReconciledBalanceMinor)
    : 0n;
  const selectedTotalMinor = lastReconciledBalanceMinor + selectedPostingsSumMinor;
  const differenceMinor =
    resolvedStatementBalanceMinor !== null
      ? selectedTotalMinor - resolvedStatementBalanceMinor
      : null;

  const isBalanced = differenceMinor === 0n;
  const candidatePostings = recSession?.candidatePostings ?? [];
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

  const canComplete =
    Boolean(recSession) &&
    isValidIsoDate(statementDate.trim()) &&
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
        description: `Returned ${result.data} posting(s) from statement ${record.statementDate} to Cleared state.`,
      });
    } catch (error) {
      setSubmitError(error instanceof Error ? error.message : "Failed to undo reconciliation.");
    } finally {
      setPendingUndoId(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="lg" className="flex max-h-[90vh] flex-col overflow-hidden">
        <DialogHeader>
          <div className="flex flex-wrap items-center gap-2">
            <Scale aria-hidden="true" className="h-4 w-4 text-accent" />
            <DialogTitle>Reconcile Statement</DialogTitle>
            {recSession && (
              <Badge tone="neutral" mono size="xs">
                {recSession.currencyCode}
              </Badge>
            )}
          </div>
          <DialogDescription>
            {recSession ? (
              <AccountPathDisplay path={recSession.accountPath} className="mt-0.5" />
            ) : (
              "Match cleared postings against your external bank or card statement ending balance."
            )}
          </DialogDescription>
        </DialogHeader>

        <form
          onSubmit={(event) => void handleComplete(event)}
          noValidate
          className="flex min-h-0 flex-1 flex-col"
        >
          <DialogBody className="flex-1 space-y-4 overflow-y-auto">
            {sessionQuery.isError ? (
              <AlertBanner
                tone="negative"
                onRetry={() => void sessionQuery.refetch()}
                className="px-3 py-2.5"
              >
                {sessionQuery.error instanceof Error
                  ? sessionQuery.error.message
                  : "Failed to load reconciliation session."}
              </AlertBanner>
            ) : sessionQuery.isLoading || !recSession ? (
              <div className="py-10 text-center font-mono text-xs text-ink-muted">
                Loading statement reconciliation session...
              </div>
            ) : (
              <Tabs
                value={activeTab}
                onValueChange={(value) => setActiveTab(value as ReconcileTab)}
              >
                <TabsList variant="segmented" aria-label="Reconciliation views">
                  <TabsTrigger value="reconcile">
                    <span>Reconcile</span>
                    <Badge tone="neutral" mono size="xs">
                      {candidatePostings.length}
                    </Badge>
                  </TabsTrigger>
                  <TabsTrigger value="history">
                    <History aria-hidden="true" className="h-3 w-3" />
                    <span>History</span>
                    <Badge tone="neutral" mono size="xs">
                      {historyRecords.length}
                    </Badge>
                  </TabsTrigger>
                </TabsList>

                <TabsContent value="reconcile" className="space-y-4">
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                    <div className="rounded-xs border border-hairline bg-canvas px-3 py-2.5">
                      <div className="font-mono text-caption uppercase tracking-wider text-ink-muted">
                        Last Reconciled Balance
                      </div>
                      <div className="mt-1 font-mono text-sm font-semibold text-ink tabular-nums">
                        {formatMinorMoney(recSession.lastReconciledBalanceMinor, exponent, symbol, {
                          privacyBlur: privacyMode,
                        })}
                      </div>
                      <div className="mt-0.5 font-mono text-caption text-ink-muted">
                        {recSession.lastReconciledDate
                          ? `Through ${recSession.lastReconciledDate}`
                          : "No prior statement"}
                      </div>
                    </div>

                    <div className="rounded-xs border border-hairline bg-canvas px-3 py-2.5">
                      <div className="font-mono text-caption uppercase tracking-wider text-ink-muted">
                        Selected Total
                      </div>
                      <div className="mt-1 font-mono text-sm font-semibold text-ink tabular-nums">
                        {privacyMode
                          ? PRIVACY_MASK
                          : formatMinorBigIntMoney(selectedTotalMinor, exponent, symbol)}
                      </div>
                      <div className="mt-0.5 font-mono text-caption text-ink-muted tabular-nums">
                        {selectedPostingIds.size} of {candidatePostings.length} selected
                      </div>
                    </div>

                    <div className="rounded-xs border border-hairline bg-canvas px-3 py-2.5">
                      <div className="font-mono text-caption uppercase tracking-wider text-ink-muted">
                        Difference
                      </div>
                      <div className="mt-1.5">
                        {differenceMinor === null ? (
                          <Badge tone="neutral" mono size="sm">
                            Enter ending balance
                          </Badge>
                        ) : isBalanced ? (
                          <Badge tone="positive" mono size="sm">
                            {privacyMode
                              ? "Δ •••••• ✓"
                              : `Δ ${formatMinorBigIntDecimal(0n, exponent)} ✓`}
                          </Badge>
                        ) : (
                          <Badge tone="negative" mono size="sm">
                            {privacyMode
                              ? "Δ ••••••"
                              : `Δ ${formatMinorBigIntMoney(differenceMinor, exponent, symbol, {
                                  showSign: true,
                                })}`}
                          </Badge>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <FieldLabel htmlFor="reconcile-statement-date" required>
                        Statement Date
                      </FieldLabel>
                      <DateInput
                        id="reconcile-statement-date"
                        value={statementDate}
                        onValueChange={(nextDate) => {
                          setStatementDate(nextDate);
                          setSubmitError(null);
                        }}
                        placeholder="YYYY-MM-DD"
                        disabled={isSubmitting}
                        containerClassName="w-full"
                      />
                    </div>

                    <div className="space-y-1.5">
                      <FieldLabel
                        htmlFor="reconcile-statement-balance"
                        required
                        hint={recSession.currencyCode}
                      >
                        Statement Ending Balance
                      </FieldLabel>
                      <Input
                        id="reconcile-statement-balance"
                        mono
                        value={statementBalanceText}
                        onChange={(event) => {
                          setStatementBalanceText(event.target.value);
                          setSubmitError(null);
                        }}
                        placeholder="0.00"
                        disabled={isSubmitting}
                      />
                      {evaluatedBalance?.error && (
                        <p className="font-mono text-caption text-negative">
                          {evaluatedBalance.error}
                        </p>
                      )}
                    </div>
                  </div>

                  <ReconcileCandidatesList
                    candidatePostings={candidatePostings}
                    selectedPostingIds={selectedPostingIds}
                    allCandidatesSelected={allCandidatesSelected}
                    privacyMode={privacyMode}
                    disabled={isSubmitting}
                    onTogglePosting={togglePosting}
                    onToggleAll={handleToggleAll}
                  />
                </TabsContent>

                <TabsContent value="history">
                  <ReconcileHistoryTable
                    historyRecords={historyRecords}
                    exponent={exponent}
                    symbol={symbol}
                    privacyMode={privacyMode}
                    isError={historyQuery.isError}
                    error={historyQuery.error}
                    canUnreconcile={accountingPolicy === "FlexiblePersonal"}
                    pendingUndoId={pendingUndoId}
                    onUndoReconciliation={(record) => void handleUndoReconciliation(record)}
                  />
                </TabsContent>
              </Tabs>
            )}

            <FieldError>{submitError}</FieldError>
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
            {activeTab === "reconcile" && (
              <Button
                type="submit"
                variant="primary"
                size="sm"
                leftIcon={<CheckCircle2 className="h-3.5 w-3.5" />}
                disabled={!canComplete}
                loading={isSubmitting}
              >
                Complete Reconciliation
              </Button>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
