import { CheckCircle2, History, Scale } from "lucide-react";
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
import { formatMinorMoney } from "@/lib/format";
import { formatMinorBigIntDecimal, formatMinorBigIntMoney, PRIVACY_MASK } from "@/lib/money";
import { useUiStore } from "@/stores/uiStore";
import { ReconcileCandidatesList } from "./ReconcileCandidatesList";
import { ReconcileHistoryTable } from "./ReconcileHistoryTable";
import { type ReconcileTab, useReconcileModal } from "./useReconcileModal";

export interface ReconcileStatementModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  accountId: string | null;
}

export function ReconcileStatementModal({
  open,
  onOpenChange,
  accountId,
}: ReconcileStatementModalProps) {
  const privacyMode = useUiStore((state) => state.privacyMode);
  const {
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
  } = useReconcileModal(open, accountId, onOpenChange);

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
                              ? `Δ ${PRIVACY_MASK} ✓`
                              : `Δ ${formatMinorBigIntDecimal(0n, exponent)} ✓`}
                          </Badge>
                        ) : (
                          <Badge tone="negative" mono size="sm">
                            {privacyMode
                              ? `Δ ${PRIVACY_MASK}`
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
                        aria-describedby={submitError ? "reconcile-submit-error" : undefined}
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

            <FieldError id="reconcile-submit-error">{submitError}</FieldError>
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
