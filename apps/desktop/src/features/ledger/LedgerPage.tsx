import { useQuery } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PageBody, PageFrame, PageHeader, PageToolbar } from "@/components/shell";
import { Badge, Button, Status } from "@/components/ui";
import { ACCOUNTS_QUERY_KEY, accountListQueryKey } from "@/features/accounts/queryKeys";
import { type AccountingPolicy, commands, type LedgerEntryDetail_Serialize } from "@/lib/bindings";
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
import {
  LEDGER_QUERY_KEY,
  ledgerPageQueryKey,
  tagsQueryKey,
  vaultSettingsQueryKey,
} from "./queryKeys";

export interface LedgerPageProps {
  baseCurrency?: string;
  initialEntryId?: string | null;
  onInitialEntryConsumed?: () => void;
}

const PAGE_SIZE = 50;

/**
 * Primary high-density Double-Entry Ledger Workbench featuring a pinned header,
 * pinned multi-facet filter toolbar, full-viewport virtualized table with bulk
 * statement clearing, and 380px Entry Inspector Drawer with Storno Reversal.
 */
export function LedgerPage({
  baseCurrency: propBaseCurrency,
  initialEntryId = null,
  onInitialEntryConsumed,
}: LedgerPageProps) {
  const session = useSessionStore((state) => state.session);
  const pushToast = useUiStore((state) => state.pushToast);
  const openEntryComposer = useUiStore((state) => state.openEntryComposer);
  const ledgerAccountPrefixFilter = useUiStore((state) => state.ledgerAccountPrefixFilter);
  const clearLedgerAccountPrefixFilter = useUiStore(
    (state) => state.clearLedgerAccountPrefixFilter,
  );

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

  const consumedInitialEntryIdRef = useRef<string | null>(null);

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

  const handleEditEntry = (entry: LedgerEntryDetail_Serialize) => {
    setActiveEntryId(null);
    openEntryComposer({ mode: "split", editingEntry: entry });
  };

  const handleDuplicateEntry = (entry: LedgerEntryDetail_Serialize) => {
    setActiveEntryId(null);
    openEntryComposer({
      mode: entry.entryMode === "Split" ? "split" : "quick",
      duplicateFrom: entry,
    });
  };

  const hasActiveFilters = countActiveLedgerFilters(filterState) > 0;

  return (
    <PageFrame>
      <PageHeader>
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
          <Button
            type="button"
            variant="primary"
            size="sm"
            leftIcon={<Plus className="h-3.5 w-3.5" />}
            onClick={() => openEntryComposer()}
          >
            <span>New Entry</span>
            <kbd className="ml-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-xs border border-black/25 bg-black/15 px-1 font-mono text-[10px] leading-none">
              N
            </kbd>
          </Button>
        </div>
      </PageHeader>

      <PageToolbar>
        <LedgerFilterBar
          embedded
          value={filterState}
          onChange={handleFilterChange}
          accounts={accounts}
          currencies={currencies}
          tags={tags}
        />
      </PageToolbar>

      <PageBody scroll="none">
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
      </PageBody>

      <EntryInspectorDrawer
        entryId={activeEntryId}
        accountingPolicy={accountingPolicy}
        onClose={() => setActiveEntryId(null)}
        onSelectEntry={(id) => setActiveEntryId(id)}
        onEditEntry={handleEditEntry}
        onDuplicateEntry={handleDuplicateEntry}
      />
    </PageFrame>
  );
}
