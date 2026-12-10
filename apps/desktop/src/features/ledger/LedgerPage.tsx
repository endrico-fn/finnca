import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Badge, Status } from "@/components/ui";
import { getTodayIsoDate } from "@/features/accounts/accountMeta";
import { ACCOUNTS_QUERY_KEY, accountListQueryKey } from "@/features/accounts/queryKeys";
import {
  type AccountingPolicy,
  type CurrencyDef,
  commands,
  type LedgerEntryDetail,
  type QuickEntryKind,
} from "@/lib/bindings";
import { currenciesCatalogQueryKey, fetchCurrenciesFromIpc } from "@/lib/currencies";
import { formatFinncaError } from "@/lib/format";
import { queryClient } from "@/lib/queryClient";
import { useSessionStore } from "@/stores/sessionStore";
import { useUiStore } from "@/stores/uiStore";
import { EntryInspectorDrawer } from "./EntryInspectorDrawer";
import {
  countActiveLedgerFilters,
  DEFAULT_LEDGER_FILTER,
  LedgerFilterBar,
  type LedgerFilterState,
  toLedgerQueryFilter,
} from "./LedgerFilterBar";
import { LedgerTable } from "./LedgerTable";
import { type QuickDraftSeed, QuickInputBar } from "./QuickInputBar";
import {
  LEDGER_QUERY_KEY,
  ledgerPageQueryKey,
  tagsQueryKey,
  vaultSettingsQueryKey,
} from "./queryKeys";
import { type SplitDraftSeed, SplitJournalComposer } from "./SplitJournalComposer";
import { formatMinorBigIntDecimal } from "./splitMath";

export interface LedgerPageProps {
  baseCurrency?: string;
  initialEntryId?: string | null;
  onInitialEntryConsumed?: () => void;
  focusNonce?: number;
}

const PAGE_SIZE = 50;

function isEditableKeyboardTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  if (target.isContentEditable) {
    return true;
  }
  const tagName = target.tagName;
  if (tagName === "INPUT" || tagName === "TEXTAREA" || tagName === "SELECT") {
    return true;
  }
  return Boolean(target.closest('[contenteditable="true"], [role="textbox"]'));
}

function buildQuickDraftFromEntry(entry: LedgerEntryDetail, nonce: number): QuickDraftSeed | null {
  if (entry.entryMode !== "Quick") {
    return null;
  }
  const userPostings = entry.postings.filter((posting) => !posting.isSystemAccount);
  const fromPosting = userPostings.find((posting) => posting.amountMinor < 0);
  const toPosting = userPostings.find((posting) => posting.amountMinor > 0);
  if (userPostings.length !== 2 || !fromPosting || !toPosting) {
    return null;
  }

  let kind: QuickEntryKind = "Transfer";
  if (toPosting.accountType === "Expense") {
    kind = "Expense";
  } else if (fromPosting.accountType === "Income") {
    kind = "Income";
  }

  const isCrossCurrency = fromPosting.currencyCode !== toPosting.currencyCode;
  return {
    nonce,
    kind,
    entryDate: getTodayIsoDate(),
    payee: entry.payee,
    description: entry.description,
    fromAccountId: fromPosting.accountId,
    toAccountId: toPosting.accountId,
    amountExpression: formatMinorBigIntDecimal(
      BigInt(-fromPosting.amountMinor),
      fromPosting.exponent,
    ),
    currencyCode: fromPosting.currencyCode,
    targetAmountExpression: isCrossCurrency
      ? formatMinorBigIntDecimal(BigInt(toPosting.amountMinor), toPosting.exponent)
      : "",
    fxRateDecimal: "",
    tags: entry.tags.map((tag) => tag.name),
  };
}

function buildSplitDraftFromEntry(entry: LedgerEntryDetail, nonce: number): SplitDraftSeed {
  const sourcePostings = entry.postings.filter((posting) => !posting.isSystemAccount);
  const linesToCopy = sourcePostings.length >= 2 ? sourcePostings : entry.postings;

  return {
    nonce,
    entryDate: getTodayIsoDate(),
    payee: entry.payee,
    description: entry.description,
    referenceNo: entry.referenceNo,
    tags: entry.tags.map((tag) => tag.name),
    lines: linesToCopy.map((posting) => {
      const isDebit = posting.amountMinor > 0;
      const absMinor = isDebit ? BigInt(posting.amountMinor) : BigInt(-posting.amountMinor);
      const formatted = formatMinorBigIntDecimal(absMinor, posting.exponent);
      return {
        accountId: posting.accountId,
        currencyCode: posting.currencyCode,
        debitText: isDebit ? formatted : "",
        creditText: !isDebit ? formatted : "",
        memo: posting.memo,
      };
    }),
  };
}

/**
 * Primary high-density Double-Entry Ledger Workbench combining docked Quick InputBar,
 * Split Journal Composer (`Shift+J`), multi-facet filter bar, virtualized table with
 * bulk statement clearing, and 380px Entry Inspector Drawer with Storno Reversal.
 */
export function LedgerPage({
  baseCurrency: propBaseCurrency,
  initialEntryId = null,
  onInitialEntryConsumed,
  focusNonce = 0,
}: LedgerPageProps) {
  const session = useSessionStore((state) => state.session);
  const pushToast = useUiStore((state) => state.pushToast);
  const quickEntryFocusNonce = useUiStore((state) => state.quickEntryFocusNonce);
  const pendingQuickEntryFocus = useUiStore((state) => state.pendingQuickEntryFocus);
  const clearQuickEntryFocus = useUiStore((state) => state.clearQuickEntryFocus);
  const ledgerAccountPrefixFilter = useUiStore((state) => state.ledgerAccountPrefixFilter);
  const clearLedgerAccountPrefixFilter = useUiStore(
    (state) => state.clearLedgerAccountPrefixFilter,
  );

  const [composerMode, setComposerMode] = useState<"quick" | "split">("quick");
  const [hasToggledMode, setHasToggledMode] = useState(false);
  const [editingEntry, setEditingEntry] = useState<LedgerEntryDetail | null>(null);
  const [quickDraftSeed, setQuickDraftSeed] = useState<QuickDraftSeed | null>(null);
  const [splitDraftSeed, setSplitDraftSeed] = useState<SplitDraftSeed | null>(null);
  const [filterState, setFilterState] = useState<LedgerFilterState>(() => {
    const initialPrefix = useUiStore.getState().ledgerAccountPrefixFilter;
    return initialPrefix
      ? { ...DEFAULT_LEDGER_FILTER, accountPathPrefix: initialPrefix }
      : DEFAULT_LEDGER_FILTER;
  });
  const [offset, setOffset] = useState(0);
  const [activeEntryId, setActiveEntryId] = useState<string | null>(initialEntryId);
  const [selectedEntryIds, setSelectedEntryIds] = useState<string[]>([]);
  const [isBulkMutating, setIsBulkMutating] = useState(false);
  const [storeFocusNonce, setStoreFocusNonce] = useState(0);

  const draftNonceRef = useRef(0);
  const consumedInitialEntryIdRef = useRef<string | null>(null);
  const lastQuickFocusNonceRef = useRef(quickEntryFocusNonce);
  const editingEntryRef = useRef(editingEntry);
  editingEntryRef.current = editingEntry;

  useEffect(() => {
    if (pendingQuickEntryFocus || quickEntryFocusNonce !== lastQuickFocusNonceRef.current) {
      lastQuickFocusNonceRef.current = quickEntryFocusNonce;
      if (pendingQuickEntryFocus) {
        clearQuickEntryFocus();
      }
      if (!editingEntryRef.current) {
        setHasToggledMode(true);
        setComposerMode("quick");
      }
      setStoreFocusNonce((prev) => prev + 1);
    }
  }, [quickEntryFocusNonce, pendingQuickEntryFocus, clearQuickEntryFocus]);

  useEffect(() => {
    if (!ledgerAccountPrefixFilter) {
      return;
    }
    setFilterState((prev) =>
      prev.accountPathPrefix === ledgerAccountPrefixFilter
        ? prev
        : {
            ...DEFAULT_LEDGER_FILTER,
            accountPathPrefix: ledgerAccountPrefixFilter,
          },
    );
    setOffset(0);
    setSelectedEntryIds([]);
    clearLedgerAccountPrefixFilter();
  }, [ledgerAccountPrefixFilter, clearLedgerAccountPrefixFilter]);

  useEffect(() => {
    if (!initialEntryId) {
      consumedInitialEntryIdRef.current = null;
      return;
    }
    if (consumedInitialEntryIdRef.current === initialEntryId) {
      return;
    }
    consumedInitialEntryIdRef.current = initialEntryId;
    setActiveEntryId(initialEntryId);
    onInitialEntryConsumed?.();
  }, [initialEntryId, onInitialEntryConsumed]);

  const settingsQuery = useQuery({
    queryKey: vaultSettingsQueryKey(session?.vaultId),
    enabled: Boolean(session),
    queryFn: async () => {
      const result = await commands.getSettings();
      if (result.status === "error") {
        throw new Error(formatFinncaError(result.error));
      }
      return result.data;
    },
  });

  useEffect(() => {
    if (!hasToggledMode && !editingEntry && settingsQuery.data?.defaultEntryMode === "Split") {
      setComposerMode("split");
    }
  }, [hasToggledMode, editingEntry, settingsQuery.data?.defaultEntryMode]);

  const accountsQuery = useQuery({
    queryKey: accountListQueryKey(session?.vaultId, false, false),
    queryFn: async () => {
      const result = await commands.listAccounts({
        accountType: null,
        search: null,
        includeArchived: false,
        includeSystem: false,
      });
      if (result.status === "error") {
        throw new Error(formatFinncaError(result.error));
      }
      return result.data;
    },
  });

  const currenciesQuery = useQuery({
    queryKey: currenciesCatalogQueryKey(session?.vaultId),
    queryFn: fetchCurrenciesFromIpc,
  });

  const tagsQuery = useQuery({
    queryKey: tagsQueryKey(session?.vaultId),
    queryFn: async () => {
      const result = await commands.listTags();
      if (result.status === "error") {
        throw new Error(formatFinncaError(result.error));
      }
      return result.data;
    },
  });

  const queryFilter = useMemo(
    () => toLedgerQueryFilter(filterState, PAGE_SIZE, offset),
    [filterState, offset],
  );

  const ledgerQuery = useQuery({
    queryKey: ledgerPageQueryKey(session?.vaultId, queryFilter),
    queryFn: async () => {
      const result = await commands.queryEntries(queryFilter);
      if (result.status === "error") {
        throw new Error(formatFinncaError(result.error));
      }
      return result.data;
    },
  });

  const baseCurrency =
    propBaseCurrency ?? settingsQuery.data?.baseCurrency ?? session?.baseCurrency ?? "USD";
  const accountingPolicy: AccountingPolicy =
    settingsQuery.data?.accountingPolicy ?? "FlexiblePersonal";

  const accounts = accountsQuery.data ?? [];
  const currencies = currenciesQuery.data ?? [];
  const tags = tagsQuery.data ?? [];
  const items = ledgerQuery.data?.items ?? [];
  const totalCount = ledgerQuery.data?.totalCount ?? 0;
  const booksBalanced = ledgerQuery.data?.booksBalanced ?? true;

  useEffect(() => {
    if (!ledgerQuery.data) {
      return;
    }
    if (totalCount === 0 && offset !== 0) {
      setOffset(0);
      setSelectedEntryIds([]);
      return;
    }
    if (totalCount > 0 && offset >= totalCount) {
      const lastValidOffset = Math.floor((totalCount - 1) / PAGE_SIZE) * PAGE_SIZE;
      setOffset(lastValidOffset);
      setSelectedEntryIds([]);
    }
  }, [ledgerQuery.data, offset, totalCount]);

  const currencyByCode = useMemo(() => {
    const map = new Map<string, CurrencyDef>();
    for (const currency of currencies) {
      map.set(currency.code, currency);
    }
    return map;
  }, [currencies]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.repeat || event.defaultPrevented) {
        return;
      }
      if (!event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) {
        return;
      }
      if (event.key.toLowerCase() !== "j") {
        return;
      }
      const uiState = useUiStore.getState();
      if (uiState.commandPaletteOpen || uiState.vaultManagerOpen) {
        return;
      }
      if (document.querySelector('[role="dialog"]')) {
        return;
      }
      if (
        isEditableKeyboardTarget(event.target) ||
        isEditableKeyboardTarget(document.activeElement)
      ) {
        return;
      }
      if (editingEntry) {
        return;
      }

      event.preventDefault();
      setHasToggledMode(true);
      setComposerMode((prev) => (prev === "quick" ? "split" : "quick"));
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [editingEntry]);

  const handleFilterChange = (next: LedgerFilterState) => {
    setFilterState(next);
    setOffset(0);
    setSelectedEntryIds([]);
  };

  const handlePageChange = (nextOffset: number) => {
    setOffset(nextOffset);
    setSelectedEntryIds([]);
  };

  const handleToggleSelectRow = useCallback((entryId: string) => {
    setSelectedEntryIds((prev) =>
      prev.includes(entryId) ? prev.filter((id) => id !== entryId) : [...prev, entryId],
    );
  }, []);

  const handleToggleSelectAllPage = useCallback(
    (checked: boolean) => {
      if (!checked) {
        setSelectedEntryIds([]);
        return;
      }
      setSelectedEntryIds(items.map((item) => item.id));
    },
    [items],
  );

  const handleBulkReconcile = async (targetState: "Cleared" | "Uncleared") => {
    if (selectedEntryIds.length === 0) {
      return;
    }

    setIsBulkMutating(true);
    try {
      const rowsById = new Map(items.map((row) => [row.id, row]));
      const postingIds: string[] = [];

      for (const id of selectedEntryIds) {
        const row = rowsById.get(id);
        if (!row) {
          continue;
        }
        if (!row.hasReconciledPostings) {
          postingIds.push(...row.postingIds);
        } else {
          const detailResult = await commands.getEntry(row.id);
          if (detailResult.status === "ok") {
            for (const posting of detailResult.data.postings) {
              if (posting.reconcileState !== "Reconciled") {
                postingIds.push(posting.id);
              }
            }
          }
        }
      }

      if (postingIds.length === 0) {
        pushToast({
          tone: "warning",
          title: "No editable postings selected",
          description: "Selected entries only contain locked Reconciled postings.",
        });
        return;
      }

      const result = await commands.updatePostingReconcileState(postingIds, targetState);
      if (result.status === "error") {
        pushToast({
          tone: "negative",
          title: "Bulk update failed",
          description: formatFinncaError(result.error),
        });
        return;
      }

      await Promise.all([
        queryClient.invalidateQueries({ queryKey: LEDGER_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: ACCOUNTS_QUERY_KEY }),
      ]);

      pushToast({
        tone: "positive",
        title: targetState === "Cleared" ? "Marked postings cleared" : "Marked postings uncleared",
        description: `Updated ${postingIds.length} ${postingIds.length === 1 ? "posting" : "postings"}`,
      });
      setSelectedEntryIds([]);
    } catch (err) {
      pushToast({
        tone: "negative",
        title: "Bulk update failed",
        description: err instanceof Error ? err.message : "Failed to update reconcile state.",
      });
    } finally {
      setIsBulkMutating(false);
    }
  };

  const handleEditEntry = (entry: LedgerEntryDetail) => {
    setEditingEntry(entry);
    setActiveEntryId(null);
  };

  const handleDuplicateEntry = (entry: LedgerEntryDetail) => {
    draftNonceRef.current += 1;
    const nonce = draftNonceRef.current;
    setEditingEntry(null);
    setActiveEntryId(null);

    const quickSeed = buildQuickDraftFromEntry(entry, nonce);
    if (quickSeed) {
      setQuickDraftSeed(quickSeed);
      setComposerMode("quick");
      setHasToggledMode(true);
      return;
    }

    setSplitDraftSeed(buildSplitDraftFromEntry(entry, nonce));
    setComposerMode("split");
    setHasToggledMode(true);
  };

  const consumeQuickDraft = useCallback(() => setQuickDraftSeed(null), []);
  const consumeSplitDraft = useCallback(() => setSplitDraftSeed(null), []);

  const hasActiveFilters = countActiveLedgerFilters(filterState) > 0;
  const showSplitComposer = composerMode === "split" || Boolean(editingEntry);

  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-4 px-6 py-5">
      <header className="flex flex-wrap items-start justify-between gap-4 border-b border-hairline pb-4">
        <div>
          <p className="font-mono text-[10px] uppercase tracking-[0.08em] text-ink-muted">
            {"WORKBENCH // LEDGER"}
          </p>
          <div className="mt-1 flex items-center gap-2.5">
            <h1 className="text-base font-semibold tracking-tight text-ink">Ledger</h1>
            <Badge tone="neutral" mono size="sm">
              {totalCount} {totalCount === 1 ? "entry" : "entries"}
            </Badge>
          </div>
          <p className="mt-0.5 text-xs text-ink-muted">
            Double-entry journal enforcing per-currency zero-sum postings and immutable audit
            trails.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Status
            tone={booksBalanced ? "positive" : "warning"}
            label={booksBalanced ? "ZERO-SUM VERIFIED" : "BOOKS UNBALANCED"}
          />
          <Badge tone="neutral" mono size="xs">
            {accountingPolicy === "StrictAudit" ? "STRICT AUDIT" : "FLEXIBLE PERSONAL"}
          </Badge>
          <Badge tone="accent" mono size="xs">
            {baseCurrency}
          </Badge>
        </div>
      </header>

      {showSplitComposer ? (
        <SplitJournalComposer
          accounts={accounts}
          currencies={currencies}
          currencyByCode={currencyByCode}
          tags={tags}
          baseCurrency={baseCurrency}
          editingEntry={editingEntry}
          initialDraft={splitDraftSeed}
          onDraftConsumed={consumeSplitDraft}
          onSwitchToQuick={() => {
            setHasToggledMode(true);
            setComposerMode("quick");
          }}
          onSaved={(saved) => {
            if (editingEntry) {
              setEditingEntry(null);
              setActiveEntryId(saved.id);
            }
          }}
          onCancelEdit={() => {
            if (editingEntry) {
              setActiveEntryId(editingEntry.id);
            }
            setEditingEntry(null);
          }}
        />
      ) : (
        <QuickInputBar
          accounts={accounts}
          currencies={currencies}
          currencyByCode={currencyByCode}
          tags={tags}
          baseCurrency={baseCurrency}
          focusNonce={focusNonce + storeFocusNonce}
          initialDraft={quickDraftSeed}
          onDraftConsumed={consumeQuickDraft}
          onSwitchToSplit={() => {
            setHasToggledMode(true);
            setComposerMode("split");
          }}
        />
      )}

      <LedgerFilterBar
        value={filterState}
        onChange={handleFilterChange}
        accounts={accounts}
        currencies={currencies}
        tags={tags}
      />

      <LedgerTable
        items={items}
        totalCount={totalCount}
        limit={PAGE_SIZE}
        offset={offset}
        isLoading={ledgerQuery.isLoading}
        isError={ledgerQuery.isError}
        errorMessage={ledgerQuery.error instanceof Error ? ledgerQuery.error.message : undefined}
        onRetry={() => void ledgerQuery.refetch()}
        activeEntryId={activeEntryId}
        selectedEntryIds={selectedEntryIds}
        onToggleSelectRow={handleToggleSelectRow}
        onToggleSelectAllPage={handleToggleSelectAllPage}
        onClearSelection={() => setSelectedEntryIds([])}
        onBulkReconcile={handleBulkReconcile}
        isBulkMutating={isBulkMutating}
        onSelectEntry={(id) => setActiveEntryId(id)}
        onPageChange={handlePageChange}
        hasActiveFilters={hasActiveFilters}
        onResetFilters={() => handleFilterChange(DEFAULT_LEDGER_FILTER)}
      />

      <EntryInspectorDrawer
        entryId={activeEntryId}
        accountingPolicy={accountingPolicy}
        onClose={() => setActiveEntryId(null)}
        onSelectEntry={(id) => setActiveEntryId(id)}
        onEditEntry={handleEditEntry}
        onDuplicateEntry={handleDuplicateEntry}
      />
    </div>
  );
}
