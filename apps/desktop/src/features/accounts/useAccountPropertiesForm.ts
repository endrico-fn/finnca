import { useQuery } from "@tanstack/react-query";
import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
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
import { getAccountTypeMeta, validateAccountPathInput } from "./accountMeta";
import { ACCOUNTS_QUERY_KEY } from "./queryKeys";

export interface UseAccountPropertiesFormArgs {
  account: AccountListItem;
  baseCurrency: string;
  onCloseDrawer: () => void;
  onDeleted?: () => void;
}

export function useAccountPropertiesForm({
  account,
  baseCurrency,
  onCloseDrawer,
  onDeleted,
}: UseAccountPropertiesFormArgs) {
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

  const applyAccountSnapshot = useCallback(
    (snapshot: {
      id: string;
      path: string;
      description: string;
      isPlaceholder: boolean;
      currencyCode: string;
      cashFlowActivity: CashFlowActivity;
      isCashEquivalent: boolean;
    }) => {
      lastSyncedRef.current = snapshot;
      hasLocalDraftRef.current = false;
      setEditPath(snapshot.path);
      setEditDescription(snapshot.description);
      setEditPlaceholder(snapshot.isPlaceholder);
      setEditCurrency(snapshot.currencyCode);
      setEditCashFlowActivity(snapshot.cashFlowActivity);
      setEditCashEquivalent(snapshot.isCashEquivalent);
    },
    [],
  );

  useEffect(() => {
    const currentCcy = account.currencyCode ?? "";
    const prev = lastSyncedRef.current;
    if (!prev || prev.id !== account.id) {
      applyAccountSnapshot({
        id: account.id,
        path: account.path,
        description: account.description,
        isPlaceholder: account.isPlaceholder,
        currencyCode: currentCcy,
        cashFlowActivity: account.cashFlowActivity,
        isCashEquivalent: account.isCashEquivalent,
      });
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
      applyAccountSnapshot({
        id: account.id,
        path: account.path,
        description: account.description,
        isPlaceholder: account.isPlaceholder,
        currencyCode: currentCcy,
        cashFlowActivity: account.cashFlowActivity,
        isCashEquivalent: account.isCashEquivalent,
      });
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
    applyAccountSnapshot,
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

  const markDraft = () => {
    hasLocalDraftRef.current = true;
  };

  const handlePathChange = (value: string) => {
    markDraft();
    setEditPath(value);
    setEditError(null);
  };

  const handleDescriptionChange = (value: string) => {
    markDraft();
    setEditDescription(value);
    setEditError(null);
  };

  const handlePlaceholderChange = (checked: boolean) => {
    markDraft();
    setEditPlaceholder(checked);
    if (!checked && typeMeta.requiresSingleCurrency && editCurrency.trim().length === 0) {
      setEditCurrency(baseCurrency);
    }
    setEditError(null);
  };

  const handleCurrencyChange = (value: string) => {
    markDraft();
    setEditCurrency(value);
    setEditError(null);
  };

  const handleCashFlowActivityChange = (value: CashFlowActivity) => {
    markDraft();
    setEditCashFlowActivity(value);
    setEditError(null);
  };

  const handleCashEquivalentChange = (isCash: boolean) => {
    markDraft();
    setEditCashEquivalent(isCash);
    setEditError(null);
  };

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

      applyAccountSnapshot({
        id: result.data.id,
        path: result.data.path,
        description: result.data.description,
        isPlaceholder: result.data.isPlaceholder,
        currencyCode: result.data.currencyCode ?? "",
        cashFlowActivity: result.data.cashFlowActivity,
        isCashEquivalent: result.data.isCashEquivalent,
      });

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

      applyAccountSnapshot({
        id: result.data.id,
        path: result.data.path,
        description: result.data.description,
        isPlaceholder: result.data.isPlaceholder,
        currencyCode: result.data.currencyCode ?? "",
        cashFlowActivity: result.data.cashFlowActivity,
        isCashEquivalent: result.data.isCashEquivalent,
      });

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

  return {
    editPath,
    editDescription,
    editPlaceholder,
    editCurrency,
    editCashFlowActivity,
    editCashEquivalent,
    cascadeArchiveChildren,
    setCascadeArchiveChildren,
    editError,
    setEditError,
    isSaving,
    isArchiving,
    confirmDeleteOpen,
    setConfirmDeleteOpen,
    isDeleting,
    canEditCurrency,
    canTogglePlaceholder,
    currencyOptions,
    typeMeta,
    isDirty,
    canDeleteAccount,
    deleteDisabledReason,
    handlePathChange,
    handleDescriptionChange,
    handlePlaceholderChange,
    handleCurrencyChange,
    handleCashFlowActivityChange,
    handleCashEquivalentChange,
    handleSave,
    handleToggleArchive,
    handleConfirmDelete,
  };
}
