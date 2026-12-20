import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ArrowLeft, Pencil, Plus, Scale, Search, X } from "lucide-react";
import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { PageBody, PageFrame, PageHeader, PageToolbar } from "@/components/shell";
import {
  AccountPathDisplay,
  AlertBanner,
  Badge,
  Button,
  DateInput,
  EmptyState,
  Input,
  KpiCard,
  LoadingState,
  Panel,
  TablePagination,
  Tabs,
  TabsList,
  TabsTrigger,
} from "@/components/ui";
import { EntryInspectorDrawer } from "@/features/ledger/EntryInspectorDrawer";
import { LEDGER_QUERY_KEY, vaultSettingsQueryKey } from "@/features/ledger/queryKeys";
import { useDebouncedValue } from "@/hooks/useDebouncedValue";
import {
  type AccountingPolicy,
  type AccountRegisterFilter,
  type AccountRegisterRow,
  commands,
  type LedgerEntryDetail_Serialize,
  type ReconcileState,
} from "@/lib/bindings";
import { formatFinncaError, formatMinorMoney } from "@/lib/format";
import { queryClient } from "@/lib/queryClient";
import { useSessionStore } from "@/stores/sessionStore";
import { useUiStore } from "@/stores/uiStore";
import { AccountInspectorDrawer } from "./AccountInspectorDrawer";
import { getAccountTypeMeta } from "./accountMeta";
import { ACCOUNTS_QUERY_KEY, accountRegisterQueryKey } from "./queryKeys";
import { ReconcileStatementModal } from "./ReconcileStatementModal";
import { RegisterRowsTable, type RegisterViewMode } from "./RegisterRowsTable";

export interface AccountRegisterViewProps {
  accountId: string;
  onBack: () => void;
}

type ReconcileFilterValue = "ALL" | ReconcileState;

const PAGE_SIZE = 50;

export function AccountRegisterView({ accountId, onBack }: AccountRegisterViewProps) {
  const session = useSessionStore((state) => state.session);
  const privacyMode = useUiStore((state) => state.privacyMode);
  const pushToast = useUiStore((state) => state.pushToast);
  const requestQuickEntry = useUiStore((state) => state.requestQuickEntry);
  const openEntryComposer = useUiStore((state) => state.openEntryComposer);
  const drilldownDateRange = useUiStore((state) => state.drilldownDateRange);
  const consumeDrilldownDateRange = useUiStore((state) => state.consumeDrilldownDateRange);

  const [viewMode, setViewMode] = useState<RegisterViewMode>("auto-split");
  const [search, setSearch] = useState("");
  const [reconcileFilter, setReconcileFilter] = useState<ReconcileFilterValue>("ALL");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [offset, setOffset] = useState(0);
  const [selectedPostingId, setSelectedPostingId] = useState<string | null>(null);
  const [inspectedEntryId, setInspectedEntryId] = useState<string | null>(null);
  const [reconcileOpen, setReconcileOpen] = useState(false);
  const [editAccountOpen, setEditAccountOpen] = useState(false);
  const [togglingPostingId, setTogglingPostingId] = useState<string | null>(null);

  useEffect(() => {
    if (!drilldownDateRange) {
      return;
    }
    setDateFrom(drilldownDateRange.dateFrom);
    setDateTo(drilldownDateRange.dateTo);
    setOffset(0);
    consumeDrilldownDateRange();
  }, [consumeDrilldownDateRange, drilldownDateRange]);

  const debouncedSearch = useDebouncedValue(search, 150);

  const registerFilter = useMemo<AccountRegisterFilter>(
    () => ({
      search: debouncedSearch.trim().length > 0 ? debouncedSearch.trim() : null,
      dateFrom: dateFrom.trim().length > 0 ? dateFrom.trim() : null,
      dateTo: dateTo.trim().length > 0 ? dateTo.trim() : null,
      reconcileState: reconcileFilter === "ALL" ? null : reconcileFilter,
      includeDrafts: true,
      limit: PAGE_SIZE,
      offset,
    }),
    [debouncedSearch, dateFrom, dateTo, reconcileFilter, offset],
  );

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

  const registerQuery = useQuery({
    queryKey: accountRegisterQueryKey(session?.vaultId, accountId, registerFilter),
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const result = await commands.getAccountRegister(accountId, registerFilter);
      if (result.status === "error") {
        throw new Error(formatFinncaError(result.error));
      }
      return result.data;
    },
  });

  const data = registerQuery.data;
  const account = data?.account ?? null;
  const rows = data?.rows ?? [];
  const summaries = data?.summaries ?? [];
  const totalCount = data?.totalCount ?? 0;
  const typeMeta = account ? getAccountTypeMeta(account.accountType) : null;
  const accountingPolicy: AccountingPolicy =
    settingsQuery.data?.accountingPolicy ?? "FlexiblePersonal";

  useEffect(() => {
    if (!data) {
      return;
    }
    if (totalCount === 0 && offset !== 0) {
      setOffset(0);
      return;
    }
    if (totalCount > 0 && offset >= totalCount) {
      setOffset(Math.floor((totalCount - 1) / PAGE_SIZE) * PAGE_SIZE);
    }
  }, [data, offset, totalCount]);

  const canReconcile = Boolean(
    account &&
      !account.isSystem &&
      account.currencyCode &&
      (account.accountType === "Asset" || account.accountType === "Liability"),
  );

  const handleToggleReconcile = useCallback(
    async (row: AccountRegisterRow) => {
      if (row.reconcileState === "Reconciled" || row.status === "Draft") {
        return;
      }
      const nextState: ReconcileState = row.reconcileState === "Cleared" ? "Uncleared" : "Cleared";
      setTogglingPostingId(row.postingId);
      try {
        const result = await commands.updatePostingReconcileState([row.postingId], nextState);
        if (result.status === "error") {
          pushToast({
            tone: "negative",
            title: "Reconcile update failed",
            description: formatFinncaError(result.error),
          });
          return;
        }
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ACCOUNTS_QUERY_KEY }),
          queryClient.invalidateQueries({ queryKey: LEDGER_QUERY_KEY }),
        ]);
      } finally {
        setTogglingPostingId(null);
      }
    },
    [pushToast],
  );

  const handleEditEntry = (entry: LedgerEntryDetail_Serialize) => {
    setInspectedEntryId(null);
    openEntryComposer({ mode: "split", editingEntry: entry });
  };

  const handleDuplicateEntry = (entry: LedgerEntryDetail_Serialize) => {
    setInspectedEntryId(null);
    openEntryComposer({
      mode: entry.entryMode === "Split" ? "split" : "quick",
      duplicateFrom: entry,
    });
  };

  const hasActiveFilters =
    search.trim().length > 0 ||
    reconcileFilter !== "ALL" ||
    dateFrom.trim().length > 0 ||
    dateTo.trim().length > 0;

  return (
    <PageFrame>
      <PageHeader>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="ghost"
              size="xs"
              leftIcon={<ArrowLeft className="h-3.5 w-3.5" />}
              onClick={onBack}
              className="px-1.5"
            >
              Accounts
            </Button>
            <span aria-hidden="true" className="text-xs text-ink-subtle">
              /
            </span>
            {account ? (
              <AccountPathDisplay path={account.path} className="text-sm" />
            ) : (
              <span className="text-sm font-semibold text-ink">Account Register</span>
            )}
            {typeMeta && (
              <Badge tone={typeMeta.badgeTone} size="xs">
                {typeMeta.label}
              </Badge>
            )}
            {account && (
              <Badge tone={account.currencyCode ? "neutral" : "accent"} mono size="xs">
                {account.currencyCode ?? "MULTI"}
              </Badge>
            )}
          </div>
          <p className="mt-0.5 text-[11px] text-ink-muted">
            {account?.description.trim() ||
              "Per-account double-entry register with exact chronological running balances."}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {account && (
            <Button
              type="button"
              variant="secondary"
              size="xs"
              leftIcon={<Pencil className="h-3.5 w-3.5 text-ink-muted" />}
              onClick={() => setEditAccountOpen(true)}
            >
              Edit Account
            </Button>
          )}
          {canReconcile && (
            <Button
              type="button"
              variant="secondary"
              size="xs"
              leftIcon={<Scale className="h-3.5 w-3.5 text-accent" />}
              onClick={() => setReconcileOpen(true)}
            >
              Reconcile Statement
            </Button>
          )}
          <Button
            type="button"
            variant="primary"
            size="xs"
            leftIcon={<Plus className="h-3.5 w-3.5" />}
            onClick={requestQuickEntry}
          >
            <span>New Entry</span>
            <kbd className="ml-1 inline-flex h-4 min-w-4 items-center justify-center rounded-xs border border-ink-inverse/25 bg-ink-inverse/15 px-1 font-mono text-[10px] leading-none text-ink-inverse">
              N
            </kbd>
          </Button>
        </div>
      </PageHeader>

      <PageToolbar innerClassName="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <Tabs value={viewMode} onValueChange={(value) => setViewMode(value as RegisterViewMode)}>
            <TabsList variant="segmented" aria-label="Register view mode" className="h-7 p-0.5">
              <TabsTrigger value="basic" className="h-6 px-2.5 text-[11px]">
                Basic
              </TabsTrigger>
              <TabsTrigger value="auto-split" className="h-6 px-2.5 text-[11px]">
                Auto-Split
              </TabsTrigger>
              <TabsTrigger value="journal" className="h-6 px-2.5 text-[11px]">
                Journal
              </TabsTrigger>
            </TabsList>
          </Tabs>

          <Tabs
            value={reconcileFilter}
            onValueChange={(value) => {
              setReconcileFilter(value as ReconcileFilterValue);
              setOffset(0);
            }}
          >
            <TabsList variant="segmented" aria-label="Reconcile state filter" className="h-7 p-0.5">
              <TabsTrigger value="ALL" className="h-6 px-2 text-[11px]">
                All
              </TabsTrigger>
              <TabsTrigger value="Uncleared" className="h-6 px-2 text-[11px]">
                Uncleared
              </TabsTrigger>
              <TabsTrigger value="Cleared" className="h-6 px-2 text-[11px]">
                Cleared
              </TabsTrigger>
              <TabsTrigger value="Reconciled" className="h-6 px-2 text-[11px]">
                Reconciled
              </TabsTrigger>
            </TabsList>
          </Tabs>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Input
            inputSize="sm"
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setOffset(0);
            }}
            placeholder="Search payee, memo, counter..."
            aria-label="Search register entries"
            containerClassName="w-[210px]"
            leadingSlot={<Search aria-hidden="true" className="h-3.5 w-3.5" />}
            trailingSlot={
              search.length > 0 ? (
                <button
                  type="button"
                  aria-label="Clear register search"
                  onClick={() => {
                    setSearch("");
                    setOffset(0);
                  }}
                  className="inline-flex h-4 w-4 cursor-pointer items-center justify-center rounded-xs text-ink-muted hover:text-ink"
                >
                  <X aria-hidden="true" className="h-3 w-3" />
                </button>
              ) : undefined
            }
          />
          <DateInput
            inputSize="sm"
            ariaLabel="Register from date"
            value={dateFrom}
            onValueChange={(nextDate) => {
              setDateFrom(nextDate);
              setOffset(0);
            }}
            clearable
            containerClassName="w-[146px]"
          />
          <DateInput
            inputSize="sm"
            ariaLabel="Register to date"
            value={dateTo}
            onValueChange={(nextDate) => {
              setDateTo(nextDate);
              setOffset(0);
            }}
            clearable
            containerClassName="w-[146px]"
          />
          {hasActiveFilters && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => {
                setSearch("");
                setReconcileFilter("ALL");
                setDateFrom("");
                setDateTo("");
                setOffset(0);
              }}
            >
              Reset
            </Button>
          )}
        </div>
      </PageToolbar>

      <PageBody scroll="none" innerClassName="gap-[var(--space-section-gap)]">
        {summaries.length > 0 && (
          <div className="grid shrink-0 grid-cols-1 gap-[var(--space-section-gap)] sm:grid-cols-2 lg:grid-cols-4">
            {summaries.map((item) => (
              <Fragment key={item.currencyCode}>
                <KpiCard
                  label="Current Balance"
                  badge={
                    <Badge tone="neutral" mono size="xs">
                      {item.currencyCode}
                    </Badge>
                  }
                  value={formatMinorMoney(item.totalMinor, item.exponent, item.symbol, {
                    privacyBlur: privacyMode,
                  })}
                  valueClassName={item.totalMinor < 0 ? "text-negative" : "text-ink"}
                />

                <KpiCard
                  label="Cleared Balance"
                  value={formatMinorMoney(item.clearedMinor, item.exponent, item.symbol, {
                    privacyBlur: privacyMode,
                  })}
                  valueClassName="text-info"
                />

                <KpiCard
                  label="Reconciled Balance"
                  value={formatMinorMoney(item.reconciledMinor, item.exponent, item.symbol, {
                    privacyBlur: privacyMode,
                  })}
                  valueClassName="text-positive"
                />

                <KpiCard label="Uncleared Postings" value={item.unclearedCount} />
              </Fragment>
            ))}
          </div>
        )}

        <Panel className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {registerQuery.isError ? (
            <AlertBanner tone="negative" borderless onRetry={() => void registerQuery.refetch()}>
              {registerQuery.error instanceof Error
                ? registerQuery.error.message
                : "Failed to load account register."}
            </AlertBanner>
          ) : registerQuery.isLoading ? (
            <LoadingState label="Loading account register..." />
          ) : rows.length === 0 ? (
            <EmptyState
              title={
                hasActiveFilters
                  ? "No register postings match your filter"
                  : "No postings recorded for this account"
              }
              description={
                hasActiveFilters
                  ? "Adjust your date range, reconcile filter, or search query."
                  : "Record a new journal entry to start tracking running balances."
              }
            />
          ) : (
            <RegisterRowsTable
              rows={rows}
              viewMode={viewMode}
              selectedPostingId={selectedPostingId}
              togglingPostingId={togglingPostingId}
              privacyMode={privacyMode}
              onSelectPosting={(postingId) =>
                setSelectedPostingId((prev) => (prev === postingId ? null : postingId))
              }
              onInspectEntry={setInspectedEntryId}
              onToggleReconcile={(row) => void handleToggleReconcile(row)}
            />
          )}

          <TablePagination
            totalCount={totalCount}
            limit={PAGE_SIZE}
            offset={offset}
            itemCount={rows.length}
            noun="postings"
            isLoading={registerQuery.isLoading}
            onPageChange={setOffset}
          />
        </Panel>
      </PageBody>

      <EntryInspectorDrawer
        entryId={inspectedEntryId}
        accountingPolicy={accountingPolicy}
        onClose={() => setInspectedEntryId(null)}
        onSelectEntry={(id) => setInspectedEntryId(id)}
        onEditEntry={handleEditEntry}
        onDuplicateEntry={handleDuplicateEntry}
      />

      <ReconcileStatementModal
        open={reconcileOpen}
        onOpenChange={setReconcileOpen}
        accountId={account?.id ?? null}
      />

      <AccountInspectorDrawer
        accountId={editAccountOpen && account ? account.id : null}
        initialAccount={account ?? null}
        baseCurrency={session?.baseCurrency ?? ""}
        onClose={() => setEditAccountOpen(false)}
        onDeleted={onBack}
      />
    </PageFrame>
  );
}
