import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PageBody, PageFrame, PageHeader, PageToolbar } from "@/components/shell";
import { Badge, Button } from "@/components/ui";
import { ACCOUNTS_QUERY_KEY, accountListQueryKey } from "@/features/accounts/queryKeys";
import { useDebouncedValue } from "@/hooks/useDebouncedValue";
import { type AccountingPolicy, commands, type LedgerEntryDetail_Serialize } from "@/lib/bindings";
import { currenciesCatalogQueryKey, fetchCurrenciesFromIpc } from "@/lib/currencies";
import { formatFinncaError } from "@/lib/format";
import { queryClient } from "@/lib/queryClient";
import { REPORTS_QUERY_KEY } from "@/lib/queryKeys";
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
  TAGS_QUERY_KEY,
  tagsQueryKey,
  vaultSettingsQueryKey,
} from "./queryKeys";

export interface LedgerPageProps {
  baseCurrency?: string;
  initialEntryId?: string | null;
  onInitialEntryConsumed?: () => void;
}

const PAGE_SIZE = 50;

export function LedgerPage({ initialEntryId = null, onInitialEntryConsumed }: LedgerPageProps) {
  const session = useSessionStore((state) => state.session);
  const pushToast = useUiStore((state) => state.pushToast);
  const openEntryComposer = useUiStore((state) => state.openEntryComposer);
  const requestQuickEntry = useUiStore((state) => state.requestQuickEntry);
  const ledgerAccountPrefixFilter = useUiStore((state) => state.ledgerAccountPrefixFilter);
  const clearLedgerAccountPrefixFilter = useUiStore(
    (state) => state.clearLedgerAccountPrefixFilter,
  );
  const drilldownDateRange = useUiStore((state) => state.drilldownDateRange);
  const consumeDrilldownDateRange = useUiStore((state) => state.consumeDrilldownDateRange);

  const [filterState, setFilterState] = useState<LedgerFilterState>(() => {
    const { ledgerAccountPrefixFilter: initialPrefix, drilldownDateRange: initialRange } =
      useUiStore.getState();
    return initialPrefix || initialRange
      ? {
          ...DEFAULT_LEDGER_FILTER,
          ...(initialPrefix ? { accountPathPrefix: initialPrefix } : {}),
          ...(initialRange ? { dateFrom: initialRange.dateFrom, dateTo: initialRange.dateTo } : {}),
        }
      : DEFAULT_LEDGER_FILTER;
  });
  const [offset, setOffset] = useState(0);
  const [activeEntryId, setActiveEntryId] = useState<string | null>(initialEntryId);
  const [selectedEntryIds, setSelectedEntryIds] = useState<string[]>([]);
  const [isBulkMutating, setIsBulkMutating] = useState(false);

  const consumedInitialEntryIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!ledgerAccountPrefixFilter && !drilldownDateRange) {
      return;
    }
    setFilterState((prev) => ({
      ...DEFAULT_LEDGER_FILTER,
      accountPathPrefix: ledgerAccountPrefixFilter ?? prev.accountPathPrefix,
      ...(drilldownDateRange
        ? { dateFrom: drilldownDateRange.dateFrom, dateTo: drilldownDateRange.dateTo }
        : {}),
    }));
    setOffset(0);
    setSelectedEntryIds([]);
    if (ledgerAccountPrefixFilter) {
      clearLedgerAccountPrefixFilter();
    }
    if (drilldownDateRange) {
      consumeDrilldownDateRange();
    }
  }, [
    ledgerAccountPrefixFilter,
    clearLedgerAccountPrefixFilter,
    drilldownDateRange,
    consumeDrilldownDateRange,
  ]);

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

  const debouncedSearch = useDebouncedValue(filterState.search, 150);
  const queryFilter = useMemo(
    () => toLedgerQueryFilter({ ...filterState, search: debouncedSearch }, PAGE_SIZE, offset),
    [debouncedSearch, filterState, offset],
  );

  const ledgerQuery = useQuery({
    queryKey: ledgerPageQueryKey(session?.vaultId, queryFilter),
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const result = await commands.queryEntries(queryFilter);
      if (result.status === "error") {
        throw new Error(formatFinncaError(result.error));
      }
      return result.data;
    },
  });

  const accountingPolicy: AccountingPolicy =
    settingsQuery.data?.accountingPolicy ?? "FlexiblePersonal";

  const accounts = accountsQuery.data ?? [];
  const currencies = currenciesQuery.data ?? [];
  const tags = tagsQuery.data ?? [];
  const items = ledgerQuery.data?.items ?? [];
  const totalCount = ledgerQuery.data?.totalCount ?? 0;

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
      const selectedRows = selectedEntryIds.flatMap((id) => {
        const row = rowsById.get(id);
        return row && row.status !== "Draft" ? [row] : [];
      });

      const postingIds = selectedRows
        .filter((row) => !row.hasReconciledPostings)
        .flatMap((row) => row.postingIds);

      // Only entries holding reconciled postings need a detail lookup; run them
      // concurrently instead of serially so bulk actions stay responsive.
      const inspected = await Promise.all(
        selectedRows
          .filter((row) => row.hasReconciledPostings)
          .map((row) => commands.getEntry(row.id)),
      );
      for (const detailResult of inspected) {
        if (detailResult.status === "ok") {
          for (const posting of detailResult.data.postings) {
            if (posting.reconcileState !== "Reconciled") {
              postingIds.push(posting.id);
            }
          }
        }
      }

      if (postingIds.length === 0) {
        pushToast({
          tone: "warning",
          title: "No editable postings selected",
          description: "Draft and locked Reconciled entries cannot be marked Cleared/Uncleared.",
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

  const handleBulkPostDrafts = async () => {
    const rowsById = new Map(items.map((row) => [row.id, row]));
    const draftIds = selectedEntryIds.filter((id) => rowsById.get(id)?.status === "Draft");
    if (draftIds.length === 0) {
      pushToast({
        tone: "warning",
        title: "No Draft entries selected",
        description: "Select one or more Draft entries to post in bulk.",
      });
      return;
    }

    setIsBulkMutating(true);
    try {
      const result = await commands.bulkPostDrafts(draftIds);
      if (result.status === "error") {
        pushToast({
          tone: "negative",
          title: "Bulk post failed",
          description: formatFinncaError(result.error),
        });
        return;
      }

      await Promise.all([
        queryClient.invalidateQueries({ queryKey: LEDGER_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: ACCOUNTS_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: REPORTS_QUERY_KEY }),
      ]);

      pushToast({
        tone: "positive",
        title: `Posted ${result.data.length} draft ${result.data.length === 1 ? "entry" : "entries"}`,
        description: "Draft entries are now finalized in the general ledger.",
      });
      setSelectedEntryIds([]);
    } catch (err) {
      pushToast({
        tone: "negative",
        title: "Bulk post failed",
        description: err instanceof Error ? err.message : "Failed to post selected drafts.",
      });
    } finally {
      setIsBulkMutating(false);
    }
  };

  const handleBulkTagEntries = async (tagNames: string[], replaceExisting: boolean) => {
    if (selectedEntryIds.length === 0) {
      return;
    }
    setIsBulkMutating(true);
    try {
      const result = await commands.bulkTagEntries(selectedEntryIds, tagNames, replaceExisting);
      if (result.status === "error") {
        pushToast({
          tone: "negative",
          title: "Bulk tag failed",
          description: formatFinncaError(result.error),
        });
        return;
      }

      await Promise.all([
        queryClient.invalidateQueries({ queryKey: LEDGER_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: TAGS_QUERY_KEY }),
      ]);

      pushToast({
        tone: "positive",
        title: replaceExisting ? "Updated tags on entries" : "Added tags to entries",
        description: `Updated ${result.data.length} journal ${result.data.length === 1 ? "entry" : "entries"}.`,
      });
      setSelectedEntryIds([]);
    } catch (err) {
      pushToast({
        tone: "negative",
        title: "Bulk tag failed",
        description: err instanceof Error ? err.message : "Failed to update tags.",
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
          <div className="flex items-center gap-2">
            <h1 className="text-title font-semibold leading-tight tracking-tight text-ink">
              Ledger
            </h1>
            <Badge tone="neutral" mono size="xs">
              {totalCount} {totalCount === 1 ? "entry" : "entries"}
            </Badge>
          </div>
          <p className="mt-0.5 text-label text-ink-muted">
            Double-entry journal enforcing per-currency zero-sum postings and immutable audit
            trails.
          </p>
        </div>

        <Button
          type="button"
          variant="primary"
          size="xs"
          leftIcon={<Plus className="h-3.5 w-3.5" />}
          onClick={requestQuickEntry}
        >
          <span>New Entry</span>
          <kbd className="ml-1 inline-flex h-4 min-w-4 items-center justify-center rounded-xs border border-ink-inverse/25 bg-ink-inverse/15 px-1 font-mono text-caption leading-none text-ink-inverse">
            N
          </kbd>
        </Button>
      </PageHeader>

      <PageToolbar>
        <LedgerFilterBar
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
          onBulkPostDrafts={handleBulkPostDrafts}
          onBulkTagEntries={handleBulkTagEntries}
          tagSuggestions={tags}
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
