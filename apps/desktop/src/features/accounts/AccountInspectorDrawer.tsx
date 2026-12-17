import { useQuery } from "@tanstack/react-query";
import { Archive, ArchiveRestore, ArrowUpRight, Lock, Save, Scale, Trash2 } from "lucide-react";
import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import {
  AccountPathDisplay,
  Badge,
  type BadgeTone,
  Button,
  FieldError,
  FieldLabel,
  Input,
  InspectorDrawer,
  Status,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui";
import {
  type AccountListItem,
  type AccountPostingSummary,
  type CurrencyDef,
  commands,
  type ReconcileState,
} from "@/lib/bindings";
import { cn } from "@/lib/cn";
import { formatFinncaError, formatMinorMoney } from "@/lib/format";
import { queryClient } from "@/lib/queryClient";
import { useSessionStore } from "@/stores/sessionStore";
import { useUiStore } from "@/stores/uiStore";
import { formatBaseEquivalent, getAccountTypeMeta, validateAccountPathInput } from "./accountMeta";
import { ACCOUNTS_QUERY_KEY, accountDetailQueryKey } from "./queryKeys";
import { ReconcileStatementModal } from "./ReconcileStatementModal";

export interface AccountInspectorDrawerProps {
  accountId: string | null;
  initialAccount?: AccountListItem | null;
  baseCurrency: string;
  currenciesByCode: ReadonlyMap<string, CurrencyDef>;
  onClose: () => void;
  onOpenEntry?: (entryId: string) => void;
}

const RECONCILE_BADGE_MAP: Record<ReconcileState, { label: string; tone: BadgeTone }> = {
  Uncleared: { label: "Uncleared", tone: "neutral" },
  Cleared: { label: "Cleared", tone: "info" },
  Reconciled: { label: "Reconciled", tone: "positive" },
};

function PostingRowItem({
  posting,
  privacyMode,
  onOpenEntry,
}: {
  posting: AccountPostingSummary;
  privacyMode: boolean;
  onOpenEntry?: (entryId: string) => void;
}) {
  const reconcileMeta = RECONCILE_BADGE_MAP[posting.reconcileState];
  const formattedAmount = formatMinorMoney(posting.amountMinor, posting.exponent, posting.symbol, {
    showSign: true,
    privacyBlur: privacyMode,
  });

  const titleText =
    posting.description.trim() || posting.payee.trim() || posting.memo.trim() || "Journal entry";
  const secondaryText =
    posting.payee.trim() && posting.payee.trim() !== titleText
      ? posting.payee.trim()
      : posting.memo.trim() && posting.memo.trim() !== titleText
        ? posting.memo.trim()
        : null;

  const content = (
    <>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span className="font-mono text-[10px] text-ink-muted tabular-nums">
            {posting.entryDate}
          </span>
          <Badge tone={reconcileMeta.tone} size="xs">
            {reconcileMeta.label}
          </Badge>
          {posting.status !== "Posted" && (
            <Badge tone={posting.status === "Draft" ? "warning" : "neutral"} size="xs">
              {posting.status}
            </Badge>
          )}
        </div>
        <div className="mt-1 truncate text-xs font-medium text-ink">{titleText}</div>
        {secondaryText && (
          <div className="mt-0.5 truncate text-[11px] text-ink-muted">{secondaryText}</div>
        )}
      </div>

      <div className="flex shrink-0 flex-col items-end gap-1">
        <span
          className={cn(
            "font-mono text-xs font-medium tabular-nums",
            posting.amountMinor < 0 ? "text-negative" : "text-positive",
          )}
        >
          {formattedAmount}
        </span>
        {onOpenEntry && (
          <ArrowUpRight
            aria-hidden="true"
            className="h-3 w-3 text-ink-subtle transition-colors group-hover:text-accent"
          />
        )}
      </div>
    </>
  );

  if (onOpenEntry) {
    return (
      <button
        type="button"
        onClick={() => onOpenEntry(posting.entryId)}
        className="group flex w-full items-start justify-between gap-3 rounded-xs border border-hairline bg-canvas/70 px-3 py-2 text-left transition-colors hover:border-hairline-strong hover:bg-hover/60 cursor-pointer"
      >
        {content}
      </button>
    );
  }

  return (
    <div className="flex items-start justify-between gap-3 rounded-xs border border-hairline bg-canvas/70 px-3 py-2">
      {content}
    </div>
  );
}

/**
 * Right-docked 380px utilitarian inspector drawer showing full flat-path metadata,
 * native balances, inline rename/description editing, archive toggle, and recent postings.
 */
export function AccountInspectorDrawer({
  accountId,
  initialAccount = null,
  baseCurrency,
  currenciesByCode,
  onClose,
  onOpenEntry,
}: AccountInspectorDrawerProps) {
  const session = useSessionStore((state) => state.session);
  const privacyMode = useUiStore((state) => state.privacyMode);
  const pushToast = useUiStore((state) => state.pushToast);
  const openLedgerForAccount = useUiStore((state) => state.openLedgerForAccount);

  const detailQuery = useQuery({
    queryKey: accountDetailQueryKey(session?.vaultId, accountId ?? ""),
    enabled: Boolean(accountId),
    queryFn: async () => {
      if (!accountId) {
        throw new Error("Missing account identifier.");
      }
      const result = await commands.getAccountDetail(accountId, 50);
      if (result.status === "error") {
        throw new Error(formatFinncaError(result.error));
      }
      return result.data;
    },
  });

  const account = detailQuery.data?.account ?? initialAccount;
  const recentPostings = detailQuery.data?.recentPostings ?? [];
  const baseCurrencyDef = currenciesByCode.get(baseCurrency);

  const [editPath, setEditPath] = useState("");
  const [editDescription, setEditDescription] = useState("");
  const [editError, setEditError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [isArchiving, setIsArchiving] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [reconcileOpen, setReconcileOpen] = useState(false);

  useEffect(() => {
    setConfirmDeleteOpen(false);
    if (!accountId) {
      setReconcileOpen(false);
    }
  }, [accountId]);

  const lastSyncedRef = useRef<{ id: string; path: string; description: string } | null>(null);
  const hasLocalDraftRef = useRef(false);

  const syncedAccountId = account?.id ?? null;
  const syncedAccountPath = account?.path ?? null;
  const syncedAccountDescription = account?.description ?? null;

  useEffect(() => {
    if (
      syncedAccountId === null ||
      syncedAccountPath === null ||
      syncedAccountDescription === null
    ) {
      lastSyncedRef.current = null;
      hasLocalDraftRef.current = false;
      return;
    }

    const prev = lastSyncedRef.current;
    if (!prev || prev.id !== syncedAccountId) {
      lastSyncedRef.current = {
        id: syncedAccountId,
        path: syncedAccountPath,
        description: syncedAccountDescription,
      };
      hasLocalDraftRef.current = false;
      setEditPath(syncedAccountPath);
      setEditDescription(syncedAccountDescription);
      setEditError(null);
      return;
    }

    if (
      !hasLocalDraftRef.current &&
      (prev.path !== syncedAccountPath || prev.description !== syncedAccountDescription)
    ) {
      lastSyncedRef.current = {
        id: syncedAccountId,
        path: syncedAccountPath,
        description: syncedAccountDescription,
      };
      setEditPath(syncedAccountPath);
      setEditDescription(syncedAccountDescription);
      setEditError(null);
    }
  }, [syncedAccountId, syncedAccountPath, syncedAccountDescription]);

  const typeMeta = account ? getAccountTypeMeta(account.accountType) : null;
  const canReconcile = Boolean(
    account &&
      !account.isSystem &&
      account.currencyCode &&
      (account.accountType === "Asset" || account.accountType === "Liability"),
  );
  const isDirty = useMemo(() => {
    if (!account) {
      return false;
    }
    return editPath.trim() !== account.path || editDescription.trim() !== account.description;
  }, [account, editPath, editDescription]);

  const handleSave = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!account || account.isSystem) {
      return;
    }

    const trimmedPath = editPath.trim();
    const pathValidation = validateAccountPathInput(trimmedPath, {
      expectedType: account.accountType,
    });
    if (pathValidation) {
      setEditError(pathValidation);
      return;
    }

    setEditError(null);
    setIsSaving(true);
    try {
      const result = await commands.updateAccount({
        id: account.id,
        path: trimmedPath,
        description: editDescription.trim(),
      });

      if (result.status === "error") {
        setEditError(formatFinncaError(result.error));
        return;
      }

      lastSyncedRef.current = {
        id: result.data.id,
        path: result.data.path,
        description: result.data.description,
      };
      hasLocalDraftRef.current = false;
      setEditPath(result.data.path);
      setEditDescription(result.data.description);

      await queryClient.invalidateQueries({ queryKey: ACCOUNTS_QUERY_KEY });
      pushToast({
        tone: "positive",
        title: "Account updated",
        description: result.data.path,
      });
    } catch (error) {
      setEditError(error instanceof Error ? error.message : "Failed to update account.");
    } finally {
      setIsSaving(false);
    }
  };

  const handleToggleArchive = async () => {
    if (!account || account.isSystem) {
      return;
    }

    const nextArchived = !account.isArchived;
    setEditError(null);
    setIsArchiving(true);
    try {
      const result = await commands.archiveAccount(account.id, nextArchived);
      if (result.status === "error") {
        setEditError(formatFinncaError(result.error));
        return;
      }

      lastSyncedRef.current = {
        id: result.data.id,
        path: result.data.path,
        description: result.data.description,
      };
      hasLocalDraftRef.current = false;
      setEditPath(result.data.path);
      setEditDescription(result.data.description);

      await queryClient.invalidateQueries({ queryKey: ACCOUNTS_QUERY_KEY });
      pushToast({
        tone: "positive",
        title: nextArchived ? "Account archived" : "Account restored",
        description: result.data.path,
      });
    } catch (error) {
      setEditError(
        error instanceof Error ? error.message : "Failed to update account archive state.",
      );
    } finally {
      setIsArchiving(false);
    }
  };

  const canDeleteAccount = Boolean(account && !account.isSystem && account.postingCount === 0);
  const deleteDisabledReason = account?.isSystem
    ? "System FX accounts cannot be deleted."
    : "Accounts with recorded postings cannot be deleted — archive instead to preserve audit history.";

  const handleConfirmDelete = async () => {
    if (!account || !canDeleteAccount) {
      return;
    }

    setEditError(null);
    setIsDeleting(true);
    try {
      const result = await commands.deleteAccount(account.id);
      if (result.status === "error") {
        setEditError(formatFinncaError(result.error));
        setConfirmDeleteOpen(false);
        return;
      }

      await queryClient.invalidateQueries({ queryKey: ACCOUNTS_QUERY_KEY });
      pushToast({
        tone: "positive",
        title: "Account deleted",
        description: account.path,
      });
      setConfirmDeleteOpen(false);
      onClose();
    } catch (error) {
      setEditError(error instanceof Error ? error.message : "Failed to delete account.");
      setConfirmDeleteOpen(false);
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <InspectorDrawer
      open={Boolean(accountId)}
      onClose={onClose}
      title={account?.path ?? "Account Inspector"}
      subtitle={
        account
          ? `${account.postingCount} ${account.postingCount === 1 ? "posting" : "postings"} · Last activity ${account.lastActivityDate ?? "—"}`
          : "Loading account details..."
      }
      badge={
        typeMeta ? (
          <Badge tone={typeMeta.badgeTone} size="xs">
            {typeMeta.label}
          </Badge>
        ) : undefined
      }
    >
      {detailQuery.isError && (
        <div
          role="alert"
          className="mb-4 flex items-center justify-between gap-2 rounded-xs border border-negative-border bg-negative-subtle px-3 py-2 text-xs text-negative"
        >
          <span>
            {detailQuery.error instanceof Error
              ? detailQuery.error.message
              : "Failed to load account detail."}
          </span>
          <Button size="xs" variant="secondary" onClick={() => void detailQuery.refetch()}>
            Retry
          </Button>
        </div>
      )}

      {!account ? (
        <div className="py-6 text-center text-xs text-ink-muted">Loading account details...</div>
      ) : (
        <div className="space-y-5">
          <section className="space-y-2 border-b border-hairline pb-4">
            <AccountPathDisplay path={account.path} showRootBadge />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge tone={account.currencyCode ? "neutral" : "accent"} mono size="xs">
                  {account.currencyCode ?? "MULTI"}
                </Badge>
                <Status
                  tone={account.isArchived ? "neutral" : "positive"}
                  label={account.isArchived ? "Archived" : "Active"}
                />
                {account.isSystem && (
                  <Badge tone="info" mono size="xs">
                    FX SYSTEM
                  </Badge>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {canReconcile && (
                  <Button
                    type="button"
                    variant="secondary"
                    size="xs"
                    leftIcon={<Scale className="h-3 w-3 text-accent" />}
                    onClick={() => setReconcileOpen(true)}
                  >
                    Reconcile Statement
                  </Button>
                )}
                <Button
                  type="button"
                  variant="secondary"
                  size="xs"
                  rightIcon={<ArrowUpRight className="h-3 w-3 text-accent" />}
                  onClick={() => openLedgerForAccount(account.path)}
                >
                  View in Ledger
                </Button>
              </div>
            </div>
          </section>

          <section className="space-y-2 border-b border-hairline pb-4">
            <h3 className="font-mono text-[10px] font-medium uppercase tracking-wider text-ink-muted">
              Native Balances
            </h3>
            {account.balances.length === 0 ? (
              <p className="font-mono text-xs text-ink-muted">
                {privacyMode ? "••••••" : "No posted balances recorded."}
              </p>
            ) : (
              <div className="space-y-2">
                {account.balances.map((balance) => {
                  const baseEq = formatBaseEquivalent(
                    balance,
                    baseCurrency,
                    baseCurrencyDef,
                    privacyMode,
                  );
                  return (
                    <div
                      key={balance.currencyCode}
                      className="flex items-baseline justify-between gap-2 rounded-xs border border-hairline bg-canvas px-3 py-2"
                    >
                      <Badge tone="neutral" mono size="xs">
                        {balance.currencyCode}
                      </Badge>
                      <div className="text-right">
                        <div
                          className={cn(
                            "font-mono text-xs font-medium tabular-nums",
                            balance.amountMinor < 0 ? "text-negative" : "text-ink",
                          )}
                        >
                          {formatMinorMoney(balance.amountMinor, balance.exponent, balance.symbol, {
                            privacyBlur: privacyMode,
                          })}
                        </div>
                        {baseEq && (
                          <div className="mt-0.5 font-mono text-[10px] text-ink-muted tabular-nums">
                            {baseEq}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <section className="space-y-3 border-b border-hairline pb-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-mono text-[10px] font-medium uppercase tracking-wider text-ink-muted">
                Account Properties
              </h3>
              {account.isSystem && (
                <Badge tone="warning" size="xs">
                  <Lock aria-hidden="true" className="h-2.5 w-2.5" />
                  <span>System Locked</span>
                </Badge>
              )}
            </div>

            {account.isSystem && (
              <p className="rounded-xs border border-hairline bg-canvas px-2.5 py-2 text-[11px] text-ink-muted">
                System-managed FX clearing accounts cannot be renamed or archived.
              </p>
            )}

            <form onSubmit={(event) => void handleSave(event)} className="space-y-3" noValidate>
              <div className="space-y-1.5">
                <FieldLabel
                  htmlFor="inspector-account-path"
                  required
                  hint={typeMeta ? `Root: ${typeMeta.rootPrefix}` : undefined}
                >
                  Account Path
                </FieldLabel>
                <Input
                  id="inspector-account-path"
                  mono
                  inputSize="sm"
                  value={editPath}
                  onChange={(event) => {
                    hasLocalDraftRef.current = true;
                    setEditPath(event.target.value);
                    setEditError(null);
                  }}
                  disabled={account.isSystem || isSaving}
                />
              </div>

              <div className="space-y-1.5">
                <FieldLabel htmlFor="inspector-account-description">Description</FieldLabel>
                <Input
                  id="inspector-account-description"
                  inputSize="sm"
                  value={editDescription}
                  onChange={(event) => {
                    hasLocalDraftRef.current = true;
                    setEditDescription(event.target.value);
                    setEditError(null);
                  }}
                  placeholder="Optional notes"
                  disabled={account.isSystem || isSaving}
                />
              </div>

              <FieldError>{editError}</FieldError>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    type="button"
                    variant={account.isArchived ? "secondary" : "danger"}
                    size="xs"
                    leftIcon={
                      account.isArchived ? (
                        <ArchiveRestore className="h-3.5 w-3.5" />
                      ) : (
                        <Archive className="h-3.5 w-3.5" />
                      )
                    }
                    disabled={account.isSystem || isSaving || isArchiving || isDeleting}
                    loading={isArchiving}
                    onClick={() => void handleToggleArchive()}
                  >
                    {account.isArchived ? "Restore Account" : "Archive Account"}
                  </Button>

                  {canDeleteAccount ? (
                    <Button
                      type="button"
                      variant="danger"
                      size="xs"
                      leftIcon={<Trash2 className="h-3.5 w-3.5" />}
                      disabled={isSaving || isArchiving || isDeleting}
                      onClick={() => {
                        setEditError(null);
                        setConfirmDeleteOpen((prev) => !prev);
                      }}
                    >
                      Delete Account
                    </Button>
                  ) : (
                    <TooltipProvider>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <span className="inline-flex">
                            <Button
                              type="button"
                              variant="danger"
                              size="xs"
                              leftIcon={<Trash2 className="h-3.5 w-3.5" />}
                              disabled
                              title={deleteDisabledReason}
                            >
                              Delete Account
                            </Button>
                          </span>
                        </TooltipTrigger>
                        <TooltipContent>{deleteDisabledReason}</TooltipContent>
                      </Tooltip>
                    </TooltipProvider>
                  )}
                </div>

                <Button
                  type="submit"
                  variant="primary"
                  size="xs"
                  leftIcon={<Save className="h-3.5 w-3.5" />}
                  disabled={account.isSystem || !isDirty || isSaving || isArchiving || isDeleting}
                  loading={isSaving}
                >
                  Save Changes
                </Button>
              </div>

              {confirmDeleteOpen && canDeleteAccount && (
                <div
                  role="alertdialog"
                  aria-label="Confirm delete account"
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xs border border-negative-border bg-negative-subtle px-3 py-2 text-xs text-negative"
                >
                  <span>Permanently delete this unused account?</span>
                  <div className="flex items-center gap-1.5">
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      disabled={isDeleting}
                      onClick={() => setConfirmDeleteOpen(false)}
                    >
                      Cancel
                    </Button>
                    <Button
                      type="button"
                      variant="danger"
                      size="xs"
                      loading={isDeleting}
                      onClick={() => void handleConfirmDelete()}
                    >
                      Confirm Delete
                    </Button>
                  </div>
                </div>
              )}
            </form>
          </section>

          <section className="space-y-2.5">
            <div className="flex items-center justify-between">
              <h3 className="font-mono text-[10px] font-medium uppercase tracking-wider text-ink-muted">
                Recent Postings
              </h3>
              <Badge tone="neutral" mono size="xs">
                {recentPostings.length}
              </Badge>
            </div>

            {detailQuery.isLoading ? (
              <p className="py-3 text-xs text-ink-muted">Loading recent postings...</p>
            ) : recentPostings.length === 0 ? (
              <p className="rounded-xs border border-hairline bg-canvas px-3 py-4 text-center text-xs text-ink-muted">
                No postings recorded for this account yet.
              </p>
            ) : (
              <div className="space-y-1.5">
                {recentPostings.map((posting) => (
                  <PostingRowItem
                    key={posting.postingId}
                    posting={posting}
                    privacyMode={privacyMode}
                    onOpenEntry={onOpenEntry}
                  />
                ))}
              </div>
            )}
          </section>
        </div>
      )}
      <ReconcileStatementModal
        open={reconcileOpen}
        onOpenChange={setReconcileOpen}
        accountId={account?.id ?? null}
      />
    </InspectorDrawer>
  );
}
