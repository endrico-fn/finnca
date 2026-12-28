import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight, Lock } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import {
  AlertBanner,
  Badge,
  type BadgeTone,
  Button,
  FieldError,
  InspectorDrawer,
} from "@/components/ui";
import { ACCOUNTS_QUERY_KEY, RECONCILIATION_QUERY_KEY } from "@/features/accounts/queryKeys";
import { expectOk } from "@/lib/api";
import {
  type AccountingPolicy,
  commands,
  type FxSnapshotInfo,
  type JournalStatus,
  type LedgerEntryDetail_Serialize,
  type ReconcileState,
} from "@/lib/bindings";
import { formatDisplayDate } from "@/lib/dates";
import { formatFinncaError } from "@/lib/format";
import { queryClient } from "@/lib/queryClient";
import { useSessionStore } from "@/stores/sessionStore";
import { useUiStore } from "@/stores/uiStore";
import { EntryInspectorActions } from "./EntryInspectorActions";
import { EntryPostingCard } from "./EntryPostingCard";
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

function canMutateLedgerEntry(entry: LedgerEntryDetail_Serialize): boolean {
  if (entry.reversalOfId !== null && entry.reversalOfId !== undefined) {
    return false;
  }
  const hasReconciled = entry.postings.some((posting) => posting.reconcileState === "Reconciled");
  if (hasReconciled) {
    return false;
  }
  // Database immutability triggers keep Posted and Reversed entries permanent across all
  // accounting policies; only Draft entries may be directly edited or deleted.
  return entry.status === "Draft";
}

export function EntryInspectorDrawer({
  entryId,
  accountingPolicy,
  onClose,
  onSelectEntry,
  onEditEntry,
  onDuplicateEntry,
}: EntryInspectorDrawerProps) {
  const session = useSessionStore((state) => state.session);
  const privacyMode = useUiStore((state) => state.privacyMode);
  const dateFormat = useUiStore((state) => state.dateFormat);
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
      return expectOk(await commands.getEntry(entryId));
    },
  });

  const [cachedEntry, setCachedEntry] = useState<LedgerEntryDetail_Serialize | null>(null);
  useEffect(() => {
    if (entryId && detailQuery.data) {
      setCachedEntry(detailQuery.data);
    }
  }, [entryId, detailQuery.data]);

  useEffect(() => {
    setReverseDialogOpen(false);
    setConfirmDelete(false);
    setActionError(null);
    setTogglingPostingId(null);
    if (entryId) {
      setCachedEntry((prev) => (prev?.id === entryId ? prev : null));
    }
  }, [entryId]);

  const entry = entryId ? (detailQuery.data ?? null) : cachedEntry;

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
  const isEditable = entry ? canMutateLedgerEntry(entry) : false;
  const isReversible = Boolean(
    entry && entry.status === "Posted" && !entry.reversedById && !hasReconciledPostings,
  );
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
        queryClient.invalidateQueries({ queryKey: RECONCILIATION_QUERY_KEY }),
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
        queryClient.invalidateQueries({ queryKey: RECONCILIATION_QUERY_KEY }),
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
        subtitle={
          entry
            ? `${formatDisplayDate(entry.entryDate, dateFormat)} · ${entry.entryMode} Entry`
            : "Loading entry..."
        }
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
        {detailQuery.isError && (
          <AlertBanner
            tone="negative"
            onRetry={() => void detailQuery.refetch()}
            className="mb-4 px-3 py-2"
          >
            {detailQuery.error instanceof Error
              ? detailQuery.error.message
              : "Failed to load journal entry."}
          </AlertBanner>
        )}

        {!entry ? (
          <div className="py-8 text-center font-mono text-xs text-ink-muted">
            Loading journal entry...
          </div>
        ) : (
          <div className="space-y-4">
            <section className="space-y-2.5 border-b border-hairline pb-4">
              <dl className="grid grid-cols-[92px_1fr] gap-x-3 gap-y-1.5 text-xs">
                <dt className="font-mono text-caption uppercase tracking-wider text-ink-muted">
                  Date
                </dt>
                <dd className="font-mono text-ink tabular-nums">
                  {formatDisplayDate(entry.entryDate, dateFormat)}
                </dd>

                <dt className="font-mono text-caption uppercase tracking-wider text-ink-muted">
                  Payee
                </dt>
                <dd className="truncate text-ink">{entry.payee.trim() || "—"}</dd>

                <dt className="font-mono text-caption uppercase tracking-wider text-ink-muted">
                  Description
                </dt>
                <dd className="text-ink-secondary">{entry.description.trim() || "—"}</dd>

                <dt className="font-mono text-caption uppercase tracking-wider text-ink-muted">
                  Reference
                </dt>
                <dd className="font-mono text-ink-secondary">{entry.referenceNo.trim() || "—"}</dd>

                <dt className="font-mono text-caption uppercase tracking-wider text-ink-muted">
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
                <h3 className="font-mono text-caption font-medium uppercase tracking-wider text-ink-muted">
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
                {entry.postings.map((posting) => (
                  <EntryPostingCard
                    key={posting.id}
                    posting={posting}
                    entryStatus={entry.status}
                    privacyMode={privacyMode}
                    isBusy={isBusy}
                    isToggling={togglingPostingId === posting.id}
                    onToggleReconcile={(id, state) => void handleTogglePostingReconcile(id, state)}
                  />
                ))}
              </div>
            </section>

            <FieldError id="entry-action-error">{actionError}</FieldError>

            <EntryInspectorActions
              entry={entry}
              describedBy={actionError ? "entry-action-error" : undefined}
              isEditable={isEditable}
              isReversible={isReversible}
              isStrictAuditGuarded={isStrictAuditGuarded}
              isBusy={isBusy}
              isPostingDraft={isPostingDraft}
              isDeleting={isDeleting}
              confirmDelete={confirmDelete}
              onPostDraft={() => void handlePostDraft()}
              onEdit={() => onEditEntry(entry)}
              onDuplicate={() => onDuplicateEntry(entry)}
              onOpenReverseDialog={() => setReverseDialogOpen(true)}
              onRequestDelete={() => setConfirmDelete(true)}
              onCancelDelete={() => setConfirmDelete(false)}
              onConfirmDelete={() => void handleDeleteConfirmed()}
            />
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
