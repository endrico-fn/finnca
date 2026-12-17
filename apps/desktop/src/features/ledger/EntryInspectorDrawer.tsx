import { useQuery } from "@tanstack/react-query";
import {
  ArrowUpRight,
  Check,
  CheckCircle2,
  Copy,
  Lock,
  Pencil,
  RotateCcw,
  Trash2,
} from "lucide-react";
import { useMemo, useState } from "react";
import {
  AccountPathDisplay,
  Badge,
  type BadgeTone,
  Button,
  FieldError,
  InspectorDrawer,
} from "@/components/ui";
import { ACCOUNTS_QUERY_KEY } from "@/features/accounts/queryKeys";
import {
  type AccountingPolicy,
  commands,
  type FxSnapshotInfo,
  type JournalStatus,
  type LedgerEntryDetail_Serialize,
  type ReconcileState,
} from "@/lib/bindings";
import { cn } from "@/lib/cn";
import { formatFinncaError, formatMinorMoney } from "@/lib/format";
import { queryClient } from "@/lib/queryClient";
import { useSessionStore } from "@/stores/sessionStore";
import { useUiStore } from "@/stores/uiStore";
import { LEDGER_QUERY_KEY, ledgerEntryQueryKey, TAGS_QUERY_KEY } from "./queryKeys";
import { ReverseEntryDialog } from "./ReverseEntryDialog";

export interface EntryInspectorDrawerProps {
  entryId: string | null;
  accountingPolicy: AccountingPolicy;
  onClose: () => void;
  onSelectEntry: (entryId: string) => void;
  onEditEntry: (entry: LedgerEntryDetail_Serialize) => void;
  onDuplicateEntry: (entry: LedgerEntryDetail_Serialize) => void;
}

const STATUS_BADGE_MAP: Record<JournalStatus, { label: string; tone: BadgeTone; muted?: boolean }> =
  {
    Draft: { label: "Draft", tone: "warning" },
    Posted: { label: "Posted", tone: "neutral" },
    Reversed: { label: "Reversed", tone: "neutral", muted: true },
  };

const RECONCILE_BADGE_MAP: Record<ReconcileState, { label: string; tone: BadgeTone }> = {
  Uncleared: { label: "Uncleared", tone: "neutral" },
  Cleared: { label: "Cleared", tone: "accent" },
  Reconciled: { label: "Reconciled", tone: "positive" },
};

/**
 * Determines whether a journal entry may be directly edited or deleted under the
 * vault's active accounting policy and posting reconciliation state.
 */
export function canMutateLedgerEntry(
  entry: LedgerEntryDetail_Serialize,
  accountingPolicy: AccountingPolicy,
): boolean {
  if (entry.reversalOfId !== null && entry.reversalOfId !== undefined) {
    return false;
  }
  const hasReconciled = entry.postings.some((posting) => posting.reconcileState === "Reconciled");
  if (hasReconciled) {
    return false;
  }
  if (entry.status === "Draft") {
    return true;
  }
  if (entry.status === "Posted") {
    return accountingPolicy === "FlexiblePersonal";
  }
  return false;
}

/**
 * Right-docked 380px utilitarian entry inspector displaying full metadata, all
 * balanced debit/credit postings, FX clearing snapshots, reconcile toggles, and
 * policy-guarded edit/delete/storno reversal actions.
 */
export function EntryInspectorDrawer({
  entryId,
  accountingPolicy,
  onClose,
  onSelectEntry,
  onEditEntry,
  onDuplicateEntry,
}: EntryInspectorDrawerProps) {
  return (
    <EntryInspectorDrawerBody
      key={entryId ?? "closed"}
      entryId={entryId}
      accountingPolicy={accountingPolicy}
      onClose={onClose}
      onSelectEntry={onSelectEntry}
      onEditEntry={onEditEntry}
      onDuplicateEntry={onDuplicateEntry}
    />
  );
}

function EntryInspectorDrawerBody({
  entryId,
  accountingPolicy,
  onClose,
  onSelectEntry,
  onEditEntry,
  onDuplicateEntry,
}: EntryInspectorDrawerProps) {
  const session = useSessionStore((state) => state.session);
  const privacyMode = useUiStore((state) => state.privacyMode);
  const pushToast = useUiStore((state) => state.pushToast);

  const [reverseDialogOpen, setReverseDialogOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [togglingPostingId, setTogglingPostingId] = useState<string | null>(null);
  const [isPostingDraft, setIsPostingDraft] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);

  const detailQuery = useQuery({
    queryKey: ledgerEntryQueryKey(session?.vaultId, entryId ?? ""),
    enabled: Boolean(entryId),
    queryFn: async () => {
      if (!entryId) {
        throw new Error("Missing journal entry identifier.");
      }
      const result = await commands.getEntry(entryId);
      if (result.status === "error") {
        throw new Error(formatFinncaError(result.error));
      }
      return result.data;
    },
  });

  const entry = detailQuery.data ?? null;

  const uniqueFxSnapshots = useMemo(() => {
    if (!entry) {
      return [];
    }
    const seen = new Map<string, FxSnapshotInfo>();
    for (const posting of entry.postings) {
      if (posting.fxRate && !seen.has(posting.fxRate.id)) {
        seen.set(posting.fxRate.id, posting.fxRate);
      }
    }
    return Array.from(seen.values());
  }, [entry]);

  const statusMeta = entry ? STATUS_BADGE_MAP[entry.status] : null;
  const hasReconciledPostings =
    entry?.postings.some((posting) => posting.reconcileState === "Reconciled") ?? false;
  const isEditable = entry ? canMutateLedgerEntry(entry, accountingPolicy) : false;
  const isReversible = Boolean(entry && entry.status === "Posted" && !entry.reversedById);
  const isStrictAuditGuarded = Boolean(
    entry && accountingPolicy === "StrictAudit" && entry.status === "Posted",
  );
  const isBusy = isPostingDraft || isDeleting || togglingPostingId !== null;

  const handleTogglePostingReconcile = async (postingId: string, currentState: ReconcileState) => {
    if (!entry || currentState === "Reconciled") {
      return;
    }

    const nextState: ReconcileState = currentState === "Cleared" ? "Uncleared" : "Cleared";
    setActionError(null);
    setTogglingPostingId(postingId);
    try {
      const result = await commands.updatePostingReconcileState([postingId], nextState);
      if (result.status === "error") {
        setActionError(formatFinncaError(result.error));
        return;
      }

      await Promise.all([
        queryClient.invalidateQueries({ queryKey: LEDGER_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: ACCOUNTS_QUERY_KEY }),
        queryClient.invalidateQueries({
          queryKey: ledgerEntryQueryKey(session?.vaultId, entry.id),
        }),
      ]);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Failed to update reconcile state.");
    } finally {
      setTogglingPostingId(null);
    }
  };

  const handlePostDraft = async () => {
    if (entry?.status !== "Draft") {
      return;
    }

    setActionError(null);
    setIsPostingDraft(true);
    try {
      const result = await commands.postDraftEntry(entry.id);
      if (result.status === "error") {
        setActionError(formatFinncaError(result.error));
        return;
      }

      await Promise.all([
        queryClient.invalidateQueries({ queryKey: LEDGER_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: ACCOUNTS_QUERY_KEY }),
        queryClient.invalidateQueries({
          queryKey: ledgerEntryQueryKey(session?.vaultId, entry.id),
        }),
      ]);

      pushToast({
        tone: "positive",
        title: "Draft entry posted",
        description: result.data.description || result.data.payee || result.data.entryDate,
      });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Failed to post draft entry.");
    } finally {
      setIsPostingDraft(false);
    }
  };

  const handleDeleteConfirmed = async () => {
    if (!entry || !isEditable) {
      return;
    }

    setActionError(null);
    setIsDeleting(true);
    try {
      const result = await commands.deleteEntry(entry.id);
      if (result.status === "error") {
        setActionError(formatFinncaError(result.error));
        return;
      }

      await Promise.all([
        queryClient.invalidateQueries({ queryKey: LEDGER_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: ACCOUNTS_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: TAGS_QUERY_KEY }),
      ]);

      pushToast({
        tone: "positive",
        title: "Journal entry deleted",
        description: entry.description || entry.payee || entry.entryDate,
      });

      onClose();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Failed to delete journal entry.");
    } finally {
      setIsDeleting(false);
    }
  };

  const drawerTitle = entry
    ? entry.description.trim() || entry.payee.trim() || "Journal Entry"
    : "Entry Inspector";

  return (
    <>
      <InspectorDrawer
        open={Boolean(entryId)}
        onClose={onClose}
        title={drawerTitle}
        subtitle={entry ? `${entry.entryDate} · ${entry.entryMode} Entry` : "Loading entry..."}
        badge={
          statusMeta ? (
            <Badge
              tone={statusMeta.tone}
              size="xs"
              className={statusMeta.muted ? "opacity-65" : undefined}
            >
              {statusMeta.label}
            </Badge>
          ) : undefined
        }
      >
        {detailQuery.isError ? (
          <div
            role="alert"
            className="mb-4 flex items-center justify-between gap-2 rounded-xs border border-negative-border bg-negative-subtle px-3 py-2 text-xs text-negative"
          >
            <span>
              {detailQuery.error instanceof Error
                ? detailQuery.error.message
                : "Failed to load journal entry."}
            </span>
            <Button size="xs" variant="secondary" onClick={() => void detailQuery.refetch()}>
              Retry
            </Button>
          </div>
        ) : null}

        {!entry ? (
          <div className="py-8 text-center font-mono text-xs text-ink-muted">
            Loading journal entry...
          </div>
        ) : (
          <div className="space-y-4">
            <section className="space-y-2.5 border-b border-hairline pb-4">
              <dl className="grid grid-cols-[92px_1fr] gap-x-3 gap-y-1.5 text-xs">
                <dt className="font-mono text-[10px] uppercase tracking-wider text-ink-muted">
                  Date
                </dt>
                <dd className="font-mono text-ink tabular-nums">{entry.entryDate}</dd>

                <dt className="font-mono text-[10px] uppercase tracking-wider text-ink-muted">
                  Payee
                </dt>
                <dd className="truncate text-ink">{entry.payee.trim() || "—"}</dd>

                <dt className="font-mono text-[10px] uppercase tracking-wider text-ink-muted">
                  Description
                </dt>
                <dd className="text-ink-secondary">{entry.description.trim() || "—"}</dd>

                <dt className="font-mono text-[10px] uppercase tracking-wider text-ink-muted">
                  Reference
                </dt>
                <dd className="font-mono text-ink-secondary">{entry.referenceNo.trim() || "—"}</dd>

                <dt className="font-mono text-[10px] uppercase tracking-wider text-ink-muted">
                  Status
                </dt>
                <dd className="flex flex-wrap items-center gap-1.5">
                  {statusMeta && (
                    <Badge
                      tone={statusMeta.tone}
                      size="xs"
                      className={statusMeta.muted ? "opacity-65" : undefined}
                    >
                      {statusMeta.label}
                    </Badge>
                  )}
                  <Badge tone="neutral" mono size="xs">
                    {entry.entryMode}
                  </Badge>
                </dd>
              </dl>

              {entry.tags.length > 0 && (
                <div className="flex flex-wrap items-center gap-1 pt-1">
                  {entry.tags.map((tag) => (
                    <Badge key={tag.id} tone="neutral" mono size="xs">
                      #{tag.name}
                    </Badge>
                  ))}
                </div>
              )}

              {(entry.reversalOfId || entry.reversedById) && (
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {entry.reversalOfId && (
                    <Button
                      type="button"
                      variant="secondary"
                      size="xs"
                      rightIcon={<ArrowUpRight className="h-3 w-3 text-accent" />}
                      onClick={() => {
                        if (entry.reversalOfId) {
                          onSelectEntry(entry.reversalOfId);
                        }
                      }}
                    >
                      Reversal of: {entry.reversalOfId.slice(0, 8)}
                    </Button>
                  )}
                  {entry.reversedById && (
                    <Button
                      type="button"
                      variant="secondary"
                      size="xs"
                      rightIcon={<ArrowUpRight className="h-3 w-3 text-accent" />}
                      onClick={() => {
                        if (entry.reversedById) {
                          onSelectEntry(entry.reversedById);
                        }
                      }}
                    >
                      Reversed by: {entry.reversedById.slice(0, 8)}
                    </Button>
                  )}
                </div>
              )}

              {isStrictAuditGuarded && (
                <div className="pt-1">
                  <Badge tone="warning" size="xs">
                    <Lock aria-hidden="true" className="h-2.5 w-2.5" />
                    <span>Strict Audit: use Storno Reversal</span>
                  </Badge>
                </div>
              )}

              {!isStrictAuditGuarded && hasReconciledPostings && entry.status === "Posted" && (
                <div className="pt-1">
                  <Badge tone="positive" size="xs">
                    <Lock aria-hidden="true" className="h-2.5 w-2.5" />
                    <span>Reconciled: edits locked</span>
                  </Badge>
                </div>
              )}
            </section>

            <section className="space-y-2.5 border-b border-hairline pb-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-mono text-[10px] font-medium uppercase tracking-wider text-ink-muted">
                  Postings
                </h3>
                <Badge tone="neutral" mono size="xs">
                  {entry.postings.length} lines
                </Badge>
              </div>

              {uniqueFxSnapshots.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {uniqueFxSnapshots.map((fx) => (
                    <Badge key={fx.id} tone="info" mono size="xs">
                      1 {fx.fromCurrency} = {fx.rateDecimal} {fx.toCurrency} ({fx.rateType})
                    </Badge>
                  ))}
                </div>
              )}

              <div className="space-y-2">
                {entry.postings.map((posting) => {
                  const isDebit = posting.amountMinor > 0;
                  const debitText = isDebit
                    ? formatMinorMoney(posting.amountMinor, posting.exponent, posting.symbol, {
                        privacyBlur: privacyMode,
                      })
                    : "—";
                  const creditText = !isDebit
                    ? formatMinorMoney(-posting.amountMinor, posting.exponent, posting.symbol, {
                        privacyBlur: privacyMode,
                      })
                    : "—";
                  const reconcileMeta = RECONCILE_BADGE_MAP[posting.reconcileState];
                  const isReconciled = posting.reconcileState === "Reconciled";

                  return (
                    <div
                      key={posting.id}
                      className={cn(
                        "rounded-xs border px-2.5 py-2",
                        posting.isSystemAccount
                          ? "border-info-border bg-canvas/50"
                          : "border-hairline bg-canvas",
                      )}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <AccountPathDisplay
                              path={posting.accountPath}
                              compact
                              className="min-w-0"
                            />
                            {posting.isSystemAccount && (
                              <Badge tone="info" mono size="xs">
                                FX CLEARING
                              </Badge>
                            )}
                          </div>
                          {posting.memo.trim().length > 0 && (
                            <p className="mt-0.5 truncate text-[11px] text-ink-muted">
                              {posting.memo}
                            </p>
                          )}
                        </div>

                        <Badge tone="neutral" mono size="xs" className="shrink-0">
                          {posting.currencyCode}
                        </Badge>
                      </div>

                      <div className="mt-2 grid grid-cols-2 gap-2 border-t border-hairline pt-1.5 text-[11px]">
                        <div>
                          <span className="block font-mono text-[9px] uppercase tracking-wider text-ink-muted">
                            Debit
                          </span>
                          <span
                            className={cn(
                              "font-mono font-medium tabular-nums",
                              isDebit ? "text-positive" : "text-ink-subtle",
                            )}
                          >
                            {debitText}
                          </span>
                        </div>
                        <div className="text-right">
                          <span className="block font-mono text-[9px] uppercase tracking-wider text-ink-muted">
                            Credit
                          </span>
                          <span
                            className={cn(
                              "font-mono font-medium tabular-nums",
                              !isDebit ? "text-negative" : "text-ink-subtle",
                            )}
                          >
                            {creditText}
                          </span>
                        </div>
                      </div>

                      <div className="mt-2 flex items-center justify-between gap-2 border-t border-hairline pt-1.5">
                        <Badge tone={reconcileMeta.tone} size="xs">
                          {isReconciled && <Lock aria-hidden="true" className="h-2.5 w-2.5" />}
                          {reconcileMeta.label}
                        </Badge>

                        {isReconciled ? (
                          <Button type="button" variant="ghost" size="xs" disabled>
                            <Lock aria-hidden="true" className="h-3 w-3" />
                            <span>Locked</span>
                          </Button>
                        ) : (
                          <Button
                            type="button"
                            variant="ghost"
                            size="xs"
                            loading={togglingPostingId === posting.id}
                            disabled={isBusy}
                            leftIcon={<Check className="h-3 w-3" />}
                            onClick={() =>
                              void handleTogglePostingReconcile(posting.id, posting.reconcileState)
                            }
                          >
                            {posting.reconcileState === "Cleared"
                              ? "Mark Uncleared"
                              : "Mark Cleared"}
                          </Button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>

            <FieldError>{actionError}</FieldError>

            <section className="space-y-2 pt-1">
              {entry.status === "Draft" && (
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  className="w-full"
                  leftIcon={<CheckCircle2 className="h-3.5 w-3.5" />}
                  loading={isPostingDraft}
                  disabled={isBusy}
                  onClick={() => void handlePostDraft()}
                >
                  Post Draft
                </Button>
              )}

              <div className="grid grid-cols-2 gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  leftIcon={<Pencil className="h-3.5 w-3.5" />}
                  disabled={!isEditable || isBusy}
                  title={
                    isStrictAuditGuarded
                      ? "Strict Audit: use Storno Reversal"
                      : !isEditable
                        ? "This entry cannot be edited directly"
                        : "Edit journal entry"
                  }
                  onClick={() => onEditEntry(entry)}
                >
                  Edit
                </Button>

                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  leftIcon={<Copy className="h-3.5 w-3.5" />}
                  disabled={isBusy}
                  onClick={() => onDuplicateEntry(entry)}
                >
                  Duplicate
                </Button>

                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  leftIcon={<RotateCcw className="h-3.5 w-3.5" />}
                  disabled={!isReversible || isBusy}
                  title={
                    !isReversible
                      ? "Only un-reversed Posted entries can be reversed"
                      : "Create linked storno reversal"
                  }
                  onClick={() => setReverseDialogOpen(true)}
                >
                  Reverse (Storno)
                </Button>

                <Button
                  type="button"
                  variant="danger"
                  size="sm"
                  leftIcon={<Trash2 className="h-3.5 w-3.5" />}
                  disabled={!isEditable || isBusy}
                  title={
                    isStrictAuditGuarded
                      ? "Strict Audit: use Storno Reversal"
                      : !isEditable
                        ? "This entry cannot be deleted"
                        : "Delete journal entry"
                  }
                  onClick={() => setConfirmDelete(true)}
                >
                  Delete
                </Button>
              </div>

              {confirmDelete && isEditable && (
                <div className="rounded-xs border border-negative-border bg-negative-subtle p-2.5 text-xs">
                  <p className="font-medium text-negative">
                    Permanently delete this entry and all postings?
                  </p>
                  <div className="mt-2 flex items-center justify-end gap-2">
                    <Button
                      type="button"
                      variant="secondary"
                      size="xs"
                      disabled={isDeleting}
                      onClick={() => setConfirmDelete(false)}
                    >
                      Cancel
                    </Button>
                    <Button
                      type="button"
                      variant="danger"
                      size="xs"
                      loading={isDeleting}
                      onClick={() => void handleDeleteConfirmed()}
                    >
                      Confirm Delete
                    </Button>
                  </div>
                </div>
              )}
            </section>
          </div>
        )}
      </InspectorDrawer>

      <ReverseEntryDialog
        entry={entry}
        open={reverseDialogOpen}
        onOpenChange={setReverseDialogOpen}
        onReversed={(reversalEntry) => onSelectEntry(reversalEntry.id)}
      />
    </>
  );
}
