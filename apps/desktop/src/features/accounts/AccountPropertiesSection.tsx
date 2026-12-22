import { useQuery } from "@tanstack/react-query";
import { Archive, ArchiveRestore, Lock, Save, Trash2 } from "lucide-react";
import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import {
  Badge,
  Button,
  Combobox,
  FieldError,
  FieldLabel,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui";
import type { AccountListItem, CashFlowActivity } from "@/lib/bindings";
import { commands } from "@/lib/bindings";
import {
  currenciesCatalogQueryKey,
  fetchCurrenciesFromIpc,
  toCurrencyComboboxOptions,
} from "@/lib/currencies";
import { formatFinncaError } from "@/lib/format";
import { queryClient } from "@/lib/queryClient";
import { useSessionStore } from "@/stores/sessionStore";
import { useUiStore } from "@/stores/uiStore";
import {
  CASH_FLOW_ACTIVITIES,
  formatCashEquivalentChoice,
  getAccountTypeMeta,
  validateAccountPathInput,
} from "./accountMeta";
import { ACCOUNTS_QUERY_KEY } from "./queryKeys";

export interface AccountPropertiesSectionProps {
  account: AccountListItem;
  baseCurrency?: string;
  onCloseDrawer: () => void;
  onDeleted?: () => void;
}

export function AccountPropertiesSection({
  account,
  baseCurrency = "",
  onCloseDrawer,
  onDeleted,
}: AccountPropertiesSectionProps) {
  const session = useSessionStore((state) => state.session);
  const pushToast = useUiStore((state) => state.pushToast);

  const [editPath, setEditPath] = useState(account.path);
  const [editDescription, setEditDescription] = useState(account.description);
  const [editPlaceholder, setEditPlaceholder] = useState(account.isPlaceholder);
  const [editCurrency, setEditCurrency] = useState(account.currencyCode ?? "");
  const [editCashFlowActivity, setEditCashFlowActivity] = useState<CashFlowActivity>(
    account.cashFlowActivity,
  );
  const [editCashEquivalent, setEditCashEquivalent] = useState(account.isCashEquivalent);
  const [cascadeArchiveChildren, setCascadeArchiveChildren] = useState(true);
  const [editError, setEditError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [isArchiving, setIsArchiving] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);

  const canEditCurrency = !account.isSystem && account.postingCount === 0;
  const canTogglePlaceholder = !account.isSystem && account.postingCount === 0;

  const currenciesQuery = useQuery({
    queryKey: currenciesCatalogQueryKey(session?.vaultId),
    queryFn: fetchCurrenciesFromIpc,
    enabled: canEditCurrency,
  });

  const currencyOptions = useMemo(() => {
    const baseOpts = toCurrencyComboboxOptions(currenciesQuery.data ?? []);
    if (account.accountType === "Asset" || account.accountType === "Liability") {
      return editPlaceholder
        ? [{ value: "", label: "Group (Rollup Only)" }, ...baseOpts]
        : baseOpts;
    }
    return [{ value: "", label: "Multi-currency (Default)" }, ...baseOpts];
  }, [account.accountType, currenciesQuery.data, editPlaceholder]);

  const lastSyncedRef = useRef<{
    id: string;
    path: string;
    description: string;
    isPlaceholder: boolean;
    currencyCode: string;
    cashFlowActivity: CashFlowActivity;
    isCashEquivalent: boolean;
  } | null>(null);
  const hasLocalDraftRef = useRef(false);

  useEffect(() => {
    const currentCcy = account.currencyCode ?? "";
    const prev = lastSyncedRef.current;
    if (!prev || prev.id !== account.id) {
      lastSyncedRef.current = {
        id: account.id,
        path: account.path,
        description: account.description,
        isPlaceholder: account.isPlaceholder,
        currencyCode: currentCcy,
        cashFlowActivity: account.cashFlowActivity,
        isCashEquivalent: account.isCashEquivalent,
      };
      hasLocalDraftRef.current = false;
      setEditPath(account.path);
      setEditDescription(account.description);
      setEditPlaceholder(account.isPlaceholder);
      setEditCurrency(currentCcy);
      setEditCashFlowActivity(account.cashFlowActivity);
      setEditCashEquivalent(account.isCashEquivalent);
      setCascadeArchiveChildren(true);
      setEditError(null);
      return;
    }

    if (
      !hasLocalDraftRef.current &&
      (prev.path !== account.path ||
        prev.description !== account.description ||
        prev.isPlaceholder !== account.isPlaceholder ||
        prev.currencyCode !== currentCcy ||
        prev.cashFlowActivity !== account.cashFlowActivity ||
        prev.isCashEquivalent !== account.isCashEquivalent)
    ) {
      lastSyncedRef.current = {
        id: account.id,
        path: account.path,
        description: account.description,
        isPlaceholder: account.isPlaceholder,
        currencyCode: currentCcy,
        cashFlowActivity: account.cashFlowActivity,
        isCashEquivalent: account.isCashEquivalent,
      };
      setEditPath(account.path);
      setEditDescription(account.description);
      setEditPlaceholder(account.isPlaceholder);
      setEditCurrency(currentCcy);
      setEditCashFlowActivity(account.cashFlowActivity);
      setEditCashEquivalent(account.isCashEquivalent);
      setEditError(null);
    }
  }, [
    account.cashFlowActivity,
    account.currencyCode,
    account.description,
    account.id,
    account.isCashEquivalent,
    account.isPlaceholder,
    account.path,
  ]);

  const typeMeta = getAccountTypeMeta(account.accountType);
  const isDirty = useMemo(
    () =>
      editPath.trim() !== account.path ||
      editDescription.trim() !== account.description ||
      editPlaceholder !== account.isPlaceholder ||
      editCurrency !== (account.currencyCode ?? "") ||
      editCashFlowActivity !== account.cashFlowActivity ||
      editCashEquivalent !== account.isCashEquivalent,
    [
      account.cashFlowActivity,
      account.currencyCode,
      account.description,
      account.isCashEquivalent,
      account.isPlaceholder,
      account.path,
      editCashEquivalent,
      editCashFlowActivity,
      editCurrency,
      editDescription,
      editPath,
      editPlaceholder,
    ],
  );

  const canDeleteAccount =
    !account.isSystem && account.postingCount === 0 && account.childCount === 0;
  const deleteDisabledReason = account.isSystem
    ? "System FX accounts cannot be deleted."
    : account.childCount > 0
      ? "Delete or move nested subaccounts before deleting this parent account."
      : "Accounts with recorded postings cannot be deleted — archive instead to preserve audit history.";

  const handleSave = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (account.isSystem) {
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

    if (typeMeta.requiresSingleCurrency && !editPlaceholder && editCurrency.trim().length === 0) {
      setEditError("Select a currency for non-placeholder Asset or Liability accounts.");
      return;
    }

    setEditError(null);
    setIsSaving(true);
    try {
      const currencyChanged = editCurrency !== (account.currencyCode ?? "");
      const result = await commands.updateAccount({
        id: account.id,
        path: trimmedPath,
        description: editDescription.trim(),
        isPlaceholder: editPlaceholder,
        currencyCode: currencyChanged ? editCurrency.trim() : null,
        cashFlowActivity:
          editCashFlowActivity === account.cashFlowActivity ? null : editCashFlowActivity,
        isCashEquivalent:
          account.accountType === "Asset" && editCashEquivalent !== account.isCashEquivalent
            ? editCashEquivalent
            : null,
        cascadeChildren: true,
      });

      if (result.status === "error") {
        setEditError(formatFinncaError(result.error));
        return;
      }

      lastSyncedRef.current = {
        id: result.data.id,
        path: result.data.path,
        description: result.data.description,
        isPlaceholder: result.data.isPlaceholder,
        currencyCode: result.data.currencyCode ?? "",
        cashFlowActivity: result.data.cashFlowActivity,
        isCashEquivalent: result.data.isCashEquivalent,
      };
      hasLocalDraftRef.current = false;
      setEditPath(result.data.path);
      setEditDescription(result.data.description);
      setEditPlaceholder(result.data.isPlaceholder);
      setEditCurrency(result.data.currencyCode ?? "");
      setEditCashFlowActivity(result.data.cashFlowActivity);
      setEditCashEquivalent(result.data.isCashEquivalent);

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
    if (account.isSystem) {
      return;
    }

    const nextArchived = !account.isArchived;
    setEditError(null);
    setIsArchiving(true);
    try {
      const result = await commands.archiveAccount(
        account.id,
        nextArchived,
        account.childCount > 0 ? cascadeArchiveChildren : false,
      );
      if (result.status === "error") {
        setEditError(formatFinncaError(result.error));
        return;
      }

      lastSyncedRef.current = {
        id: result.data.id,
        path: result.data.path,
        description: result.data.description,
        isPlaceholder: result.data.isPlaceholder,
        currencyCode: result.data.currencyCode ?? "",
        cashFlowActivity: result.data.cashFlowActivity,
        isCashEquivalent: result.data.isCashEquivalent,
      };
      hasLocalDraftRef.current = false;
      setEditPath(result.data.path);
      setEditDescription(result.data.description);
      setEditPlaceholder(result.data.isPlaceholder);
      setEditCurrency(result.data.currencyCode ?? "");
      setEditCashFlowActivity(result.data.cashFlowActivity);
      setEditCashEquivalent(result.data.isCashEquivalent);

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

  const handleConfirmDelete = async () => {
    if (!canDeleteAccount) {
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
      onCloseDrawer();
      onDeleted?.();
    } catch (error) {
      setEditError(error instanceof Error ? error.message : "Failed to delete account.");
      setConfirmDeleteOpen(false);
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-mono text-caption font-medium uppercase tracking-wider text-ink-muted">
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
        <p className="rounded-xs border border-hairline bg-canvas px-2.5 py-2 text-label text-ink-muted">
          System-managed FX clearing accounts cannot be renamed or archived.
        </p>
      )}

      <form onSubmit={(event) => void handleSave(event)} className="space-y-3" noValidate>
        <div className="space-y-1.5">
          <FieldLabel
            htmlFor="inspector-account-path"
            required
            hint={`Root: ${typeMeta.rootPrefix}`}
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
          {account.childCount > 0 && editPath.trim() !== account.path && (
            <p className="text-label text-accent">
              Renaming cascades to {account.childCount} descendant subaccount(s) and matching
              budgets.
            </p>
          )}
        </div>

        {!account.isSystem && (
          <label className="flex cursor-pointer items-start gap-2.5 rounded-xs border border-hairline bg-canvas px-2.5 py-2 text-xs">
            <input
              type="checkbox"
              checked={editPlaceholder}
              disabled={!canTogglePlaceholder || isSaving}
              onChange={(event) => {
                const checked = event.target.checked;
                hasLocalDraftRef.current = true;
                setEditPlaceholder(checked);
                if (
                  !checked &&
                  typeMeta.requiresSingleCurrency &&
                  editCurrency.trim().length === 0
                ) {
                  setEditCurrency(baseCurrency);
                }
                setEditError(null);
              }}
              className="mt-0.5 h-3.5 w-3.5 accent-accent"
            />
            <span className="min-w-0 flex-1">
              <span className="block font-medium text-ink">Group / Placeholder account</span>
              <span className="block text-label text-ink-muted">
                {canTogglePlaceholder
                  ? "Aggregates child subaccount balances without accepting direct postings."
                  : "Locked because direct postings already exist on this account."}
              </span>
            </span>
          </label>
        )}

        <div className="space-y-1.5">
          <FieldLabel
            htmlFor="inspector-account-currency"
            hint={canEditCurrency ? "Editable while unused" : "Locked after postings"}
          >
            Currency
          </FieldLabel>
          {canEditCurrency ? (
            <Combobox
              id="inspector-account-currency"
              ariaLabel="Edit account currency"
              options={currencyOptions}
              value={editCurrency}
              onValueChange={(value) => {
                hasLocalDraftRef.current = true;
                setEditCurrency(value);
                setEditError(null);
              }}
              placeholder="Select currency..."
              searchPlaceholder="Search currency code or name..."
              disabled={isSaving}
            />
          ) : (
            <div className="flex items-center justify-between rounded-xs border border-hairline bg-canvas px-2.5 py-1.5 text-xs text-ink-muted">
              <span className="font-mono text-ink-secondary">
                {account.currencyCode ?? (account.isPlaceholder ? "GROUP" : "MULTI")}
              </span>
              <span className="inline-flex items-center gap-1 text-label">
                <Lock aria-hidden="true" className="h-3 w-3" />
                <span>
                  {account.isSystem ? "System fixed" : `${account.postingCount} posting(s)`}
                </span>
              </span>
            </div>
          )}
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

        <div className="space-y-3 rounded-xs border border-hairline bg-canvas/60 px-2.5 py-2.5">
          <span className="block font-mono text-caption font-medium uppercase tracking-wider text-ink-muted">
            Classification
          </span>
          <div className="space-y-1.5">
            <FieldLabel htmlFor="inspector-cash-flow-activity" hint="Cash flow statement bucket">
              Cash Flow Activity
            </FieldLabel>
            <Select
              value={editCashFlowActivity}
              onValueChange={(value) => {
                hasLocalDraftRef.current = true;
                setEditCashFlowActivity(value as CashFlowActivity);
                setEditError(null);
              }}
              disabled={account.isSystem || isSaving}
            >
              <SelectTrigger id="inspector-cash-flow-activity" aria-label="Cash flow activity">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {CASH_FLOW_ACTIVITIES.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    <span>{item.label}</span>
                    <span className="ml-2 text-label text-ink-muted">· {item.hint}</span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {account.accountType === "Asset" && (
            <div className="space-y-1.5">
              <FieldLabel htmlFor="inspector-cash-equivalent" hint="Liquidity and runway">
                Cash Equivalent
              </FieldLabel>
              <Select
                value={formatCashEquivalentChoice(editCashEquivalent)}
                onValueChange={(value) => {
                  hasLocalDraftRef.current = true;
                  setEditCashEquivalent(value === "cash");
                  setEditError(null);
                }}
                disabled={account.isSystem || isSaving}
              >
                <SelectTrigger id="inspector-cash-equivalent" aria-label="Cash equivalent">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={formatCashEquivalentChoice(true)}>Cash equivalent</SelectItem>
                  <SelectItem value={formatCashEquivalentChoice(false)}>Non-cash asset</SelectItem>
                </SelectContent>
              </Select>
            </div>
          )}
        </div>

        {account.childCount > 0 && !account.isSystem && (
          <label className="flex cursor-pointer items-center gap-2 text-label text-ink-secondary">
            <input
              type="checkbox"
              checked={cascadeArchiveChildren}
              disabled={isArchiving || isSaving}
              onChange={(event) => setCascadeArchiveChildren(event.target.checked)}
              className="h-3.5 w-3.5 accent-accent"
            />
            <span>
              Also {account.isArchived ? "restore" : "archive"} {account.childCount} descendant
              subaccount(s)
            </span>
          </label>
        )}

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
  );
}
