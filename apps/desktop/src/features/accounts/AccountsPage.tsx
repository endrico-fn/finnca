import { useQuery } from "@tanstack/react-query";
import { type SortingState, useTable } from "@tanstack/react-table";
import {
  measureElement as defaultMeasureElement,
  observeElementRect as defaultObserveElementRect,
  useVirtualizer,
} from "@tanstack/react-virtual";
import {
  Archive,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Coins,
  FolderKanban,
  Search,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { PageBody, PageFrame, PageHeader, PageToolbar } from "@/components/shell";
import {
  AlertBanner,
  Badge,
  Button,
  EmptyState,
  Input,
  LoadingState,
  Panel,
  Tabs,
  TabsList,
  TabsTrigger,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui";
import { type CurrencyDef, commands } from "@/lib/bindings";
import { cn } from "@/lib/cn";
import { currenciesCatalogQueryKey, fetchCurrenciesFromIpc } from "@/lib/currencies";
import { formatFinncaError } from "@/lib/format";
import { matchesFuzzyPath } from "@/lib/pathFilter";
import { useSessionStore } from "@/stores/sessionStore";
import { useUiStore } from "@/stores/uiStore";
import { AccountCreateModal } from "./AccountCreateModal";
import { AccountInspectorDrawer } from "./AccountInspectorDrawer";
import { AccountRegisterView } from "./AccountRegisterView";
import { USER_ACCOUNT_TYPES, type UserAccountType } from "./accountMeta";
import {
  ACCOUNTS_FALLBACK_VIEWPORT_RECT,
  ACCOUNTS_GRID_COLUMNS,
  accountsTableFeatures,
  buildAccountsColumns,
} from "./accountsTableColumns";
import { accountListQueryKey } from "./queryKeys";

export interface AccountsPageProps {
  baseCurrency?: string;
}

type TypeFilterValue = "ALL" | UserAccountType;

export function AccountsPage({ baseCurrency: propBaseCurrency }: AccountsPageProps) {
  const session = useSessionStore((state) => state.session);
  const sessionBaseCurrency = session?.baseCurrency ?? "";
  const baseCurrency = propBaseCurrency ?? sessionBaseCurrency;
  const privacyMode = useUiStore((state) => state.privacyMode);
  const dateFormat = useUiStore((state) => state.dateFormat);
  const density = useUiStore((state) => state.density);
  const createAccountRequestNonce = useUiStore((state) => state.createAccountRequestNonce);
  const pendingCreateAccount = useUiStore((state) => state.pendingCreateAccount);
  const clearCreateAccountRequest = useUiStore((state) => state.clearCreateAccountRequest);
  const activeAccountRegisterId = useUiStore((state) => state.activeAccountRegisterId);
  const openAccountRegister = useUiStore((state) => state.openAccountRegister);
  const closeAccountRegister = useUiStore((state) => state.closeAccountRegister);

  const [typeFilter, setTypeFilter] = useState<TypeFilterValue>("ALL");
  const [searchQuery, setSearchQuery] = useState("");
  const [includeArchived, setIncludeArchived] = useState(false);
  const [includeSystem, setIncludeSystem] = useState(false);
  const [sorting, setSorting] = useState<SortingState>([{ id: "path", desc: false }]);
  const [editingAccountId, setEditingAccountId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [createPathPrefix, setCreatePathPrefix] = useState<string | undefined>(undefined);

  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const lastCreateNonceRef = useRef(createAccountRequestNonce);

  useEffect(() => {
    if (pendingCreateAccount || createAccountRequestNonce !== lastCreateNonceRef.current) {
      lastCreateNonceRef.current = createAccountRequestNonce;
      if (pendingCreateAccount) {
        clearCreateAccountRequest();
      }
      setCreatePathPrefix(undefined);
      setCreateOpen(true);
    }
  }, [createAccountRequestNonce, pendingCreateAccount, clearCreateAccountRequest]);

  const accountsQuery = useQuery({
    queryKey: accountListQueryKey(session?.vaultId, includeArchived, includeSystem),
    queryFn: async () => {
      const result = await commands.listAccounts({
        accountType: null,
        search: null,
        includeArchived,
        includeSystem,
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

  const currenciesByCode = useMemo(() => {
    const map = new Map<string, CurrencyDef>();
    for (const currency of currenciesQuery.data ?? []) {
      map.set(currency.code, currency);
    }
    return map;
  }, [currenciesQuery.data]);

  const baseCurrencyDef = currenciesByCode.get(baseCurrency);
  const allAccounts = accountsQuery.data ?? [];

  const existingPaths = useMemo(() => allAccounts.map((account) => account.path), [allAccounts]);

  const filteredAccounts = useMemo(() => {
    const trimmedQuery = searchQuery.trim();
    const lowerQuery = trimmedQuery.toLowerCase();

    return allAccounts.filter((account) => {
      if (typeFilter !== "ALL" && account.accountType !== typeFilter) {
        return false;
      }
      if (trimmedQuery.length === 0) {
        return true;
      }
      return (
        matchesFuzzyPath(account.path, trimmedQuery) ||
        (account.description.trim().length > 0 &&
          account.description.toLowerCase().includes(lowerQuery))
      );
    });
  }, [allAccounts, searchQuery, typeFilter]);

  const columns = useMemo(
    () =>
      buildAccountsColumns(
        baseCurrency,
        baseCurrencyDef,
        privacyMode,
        dateFormat,
        (account) => {
          setCreatePathPrefix(account.path);
          setCreateOpen(true);
        },
        (account) => setEditingAccountId(account.id),
      ),
    [baseCurrency, baseCurrencyDef, dateFormat, privacyMode],
  );

  const table = useTable({
    features: accountsTableFeatures,
    data: filteredAccounts,
    columns,
    getRowId: (row) => row.id,
    state: { sorting },
    onSortingChange: setSorting,
  });

  const rows = table.getRowModel().rows;

  const rowVirtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollContainerRef.current,
    initialRect: ACCOUNTS_FALLBACK_VIEWPORT_RECT,
    observeElementRect: (instance, cb) =>
      defaultObserveElementRect(instance, (rect) => {
        cb(rect.height > 0 || rect.width > 0 ? rect : ACCOUNTS_FALLBACK_VIEWPORT_RECT);
      }),
    measureElement: (element, entry, instance) => {
      const measured = defaultMeasureElement(element, entry, instance);
      if (measured > 0) {
        return measured;
      }
      const index = instance.indexFromElement(element);
      return index >= 0 ? instance.options.estimateSize(index) : 48;
    },
    getItemKey: (index) => rows[index]?.id ?? index,
    estimateSize: (index) => {
      const account = rows[index]?.original;
      if (!account) {
        return 48;
      }
      const hasDescription = account.description.trim().length > 0;
      const extraCurrencies = Math.max(0, account.balances.length - 1);
      const hasBaseEq = account.balances.some(
        (b) =>
          b.baseEquivalentMinor !== null &&
          b.baseEquivalentMinor !== undefined &&
          b.currencyCode !== baseCurrency,
      );
      const extraDensity = density === "Comfortable" ? 6 : 0;
      return (
        44 + extraDensity + (hasDescription ? 16 : 0) + extraCurrencies * 20 + (hasBaseEq ? 14 : 0)
      );
    },
    overscan: 8,
  });

  const virtualItems = rowVirtualizer.getVirtualItems();

  const editingAccount = useMemo(
    () => allAccounts.find((account) => account.id === editingAccountId) ?? null,
    [allAccounts, editingAccountId],
  );

  const hasActiveFilters =
    typeFilter !== "ALL" || searchQuery.trim().length > 0 || includeArchived || includeSystem;

  const clearAllFilters = () => {
    setTypeFilter("ALL");
    setSearchQuery("");
    setIncludeArchived(false);
    setIncludeSystem(false);
  };

  if (activeAccountRegisterId) {
    return (
      <AccountRegisterView accountId={activeAccountRegisterId} onBack={closeAccountRegister} />
    );
  }

  return (
    <PageFrame>
      <PageHeader>
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-[15px] font-semibold leading-tight tracking-tight text-ink">
              Accounts
            </h1>
            <Badge tone="neutral" mono size="xs">
              {filteredAccounts.length} {filteredAccounts.length === 1 ? "account" : "accounts"}
            </Badge>
          </div>
          <p className="mt-0.5 text-[11px] text-ink-muted">
            Hierarchical chart of accounts with rollup subtotals and native multi-currency balances.
          </p>
        </div>

        <Button
          type="button"
          variant="primary"
          size="xs"
          onClick={() => {
            setCreatePathPrefix(undefined);
            setCreateOpen(true);
          }}
        >
          + New Account
        </Button>
      </PageHeader>

      <PageToolbar innerClassName="flex flex-wrap items-center justify-between gap-2.5">
        <Tabs value={typeFilter} onValueChange={(value) => setTypeFilter(value as TypeFilterValue)}>
          <TabsList
            variant="segmented"
            aria-label="Account root classification filter"
            className="h-7 p-0.5"
          >
            <TabsTrigger value="ALL" className="h-6 px-2.5 text-[11px]">
              All
            </TabsTrigger>
            {USER_ACCOUNT_TYPES.map((item) => (
              <TabsTrigger key={item.type} value={item.type} className="h-6 px-2.5 text-[11px]">
                {item.tabLabel}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>

        <div className="flex flex-1 flex-wrap items-center justify-end gap-2">
          <div className="w-full min-w-[240px] max-w-xs">
            <Input
              inputSize="sm"
              mono
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              placeholder="Filter path (e.g. a:b:bca or cloud)..."
              aria-label="Filter account paths"
              leadingSlot={<Search aria-hidden="true" className="h-3.5 w-3.5" />}
              trailingSlot={
                searchQuery.length > 0 ? (
                  <button
                    type="button"
                    aria-label="Clear path filter"
                    onClick={() => setSearchQuery("")}
                    className="inline-flex h-4 w-4 cursor-pointer items-center justify-center rounded-xs text-ink-muted hover:text-ink"
                  >
                    <X aria-hidden="true" className="h-3 w-3" />
                  </button>
                ) : undefined
              }
            />
          </div>

          <TooltipProvider delayDuration={200}>
            <div className="flex items-center gap-1.5">
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant={includeArchived ? "secondary" : "ghost"}
                    size="xs"
                    aria-label="Show Archived"
                    aria-pressed={includeArchived}
                    onClick={() => setIncludeArchived((prev) => !prev)}
                    className={
                      includeArchived
                        ? "h-7 w-7 px-0 border-accent-border bg-accent-subtle text-ink"
                        : "h-7 w-7 px-0"
                    }
                  >
                    <Archive aria-hidden="true" className="h-3.5 w-3.5" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Show archived accounts</TooltipContent>
              </Tooltip>

              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant={includeSystem ? "secondary" : "ghost"}
                    size="xs"
                    aria-label="Show FX Clearing"
                    aria-pressed={includeSystem}
                    onClick={() => setIncludeSystem((prev) => !prev)}
                    className={
                      includeSystem
                        ? "h-7 w-7 px-0 border-accent-border bg-accent-subtle text-ink"
                        : "h-7 w-7 px-0"
                    }
                  >
                    <Coins aria-hidden="true" className="h-3.5 w-3.5" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Show Trading:FX clearing accounts</TooltipContent>
              </Tooltip>
            </div>
          </TooltipProvider>
        </div>
      </PageToolbar>

      <PageBody scroll="none">
        <Panel className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {accountsQuery.isError ? (
            <AlertBanner tone="negative" borderless onRetry={() => void accountsQuery.refetch()}>
              {accountsQuery.error instanceof Error
                ? accountsQuery.error.message
                : "Failed to load chart of accounts."}
            </AlertBanner>
          ) : accountsQuery.isLoading ? (
            <LoadingState label="Loading chart of accounts..." />
          ) : filteredAccounts.length === 0 ? (
            <EmptyState
              icon={<FolderKanban aria-hidden="true" className="h-5 w-5" strokeWidth={1.5} />}
              title={
                hasActiveFilters ? "No accounts match the active filter" : "No accounts in vault"
              }
              description={
                hasActiveFilters
                  ? "Try clearing your fuzzy path query or switching root classification tabs."
                  : "Create your first flat colon-delimited account to start recording balanced postings."
              }
              action={
                hasActiveFilters ? (
                  <Button type="button" variant="secondary" size="sm" onClick={clearAllFilters}>
                    Clear Filters
                  </Button>
                ) : (
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    onClick={() => setCreateOpen(true)}
                  >
                    Create First Account
                  </Button>
                )
              }
            />
          ) : (
            <div ref={scrollContainerRef} className="min-h-[240px] flex-1 overflow-auto">
              <table className="grid w-full min-w-[796px] border-collapse text-left">
                <thead className="sticky top-0 z-10 grid border-b border-hairline bg-elevated">
                  {table.getHeaderGroups().map((headerGroup) => (
                    <tr
                      key={headerGroup.id}
                      className="grid items-center"
                      style={{ gridTemplateColumns: ACCOUNTS_GRID_COLUMNS }}
                    >
                      {headerGroup.headers.map((header) => {
                        const canSort = header.column.getCanSort();
                        const sortState = header.column.getIsSorted();
                        const alignRight = header.column.columnDef.meta?.align === "right";
                        const ariaSort = !canSort
                          ? undefined
                          : sortState === "asc"
                            ? "ascending"
                            : sortState === "desc"
                              ? "descending"
                              : "none";

                        return (
                          <th
                            key={header.id}
                            aria-sort={ariaSort}
                            className={cn(
                              "select-none px-3 py-2 font-mono text-[10px] font-medium uppercase tracking-wider text-ink-muted",
                              alignRight && "text-right",
                            )}
                          >
                            {canSort ? (
                              <button
                                type="button"
                                onClick={header.column.getToggleSortingHandler()}
                                className={cn(
                                  "inline-flex cursor-pointer items-center gap-1 transition-colors hover:text-ink",
                                  alignRight && "flex-row-reverse",
                                )}
                              >
                                <span>
                                  {header.isPlaceholder ? null : (
                                    <table.FlexRender header={header} />
                                  )}
                                </span>
                                {sortState === "asc" ? (
                                  <ArrowUp aria-hidden="true" className="h-3 w-3 text-accent" />
                                ) : sortState === "desc" ? (
                                  <ArrowDown aria-hidden="true" className="h-3 w-3 text-accent" />
                                ) : (
                                  <ArrowUpDown
                                    aria-hidden="true"
                                    className="h-3 w-3 text-ink-subtle"
                                  />
                                )}
                              </button>
                            ) : header.isPlaceholder ? null : (
                              <table.FlexRender header={header} />
                            )}
                          </th>
                        );
                      })}
                    </tr>
                  ))}
                </thead>

                <tbody
                  className="relative grid"
                  style={{ height: `${rowVirtualizer.getTotalSize()}px` }}
                >
                  {virtualItems.map((virtualRow) => {
                    const row = rows[virtualRow.index];
                    if (!row) {
                      return null;
                    }
                    const isEditing = row.original.id === editingAccountId;

                    return (
                      <tr
                        key={row.id}
                        data-index={virtualRow.index}
                        ref={rowVirtualizer.measureElement}
                        tabIndex={0}
                        aria-selected={isEditing}
                        onClick={() => openAccountRegister(row.original.id)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter" || event.key === " ") {
                            event.preventDefault();
                            openAccountRegister(row.original.id);
                          }
                        }}
                        className={cn(
                          "absolute top-0 left-0 grid w-full cursor-pointer items-center border-b border-hairline transition-colors duration-75",
                          "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-accent",
                          isEditing ? "bg-active" : "hover:bg-hover/60",
                          row.original.isArchived && "opacity-70",
                        )}
                        style={{
                          gridTemplateColumns: ACCOUNTS_GRID_COLUMNS,
                          transform: `translateY(${virtualRow.start}px)`,
                        }}
                      >
                        {row.getAllCells().map((cell) => {
                          const alignRight = cell.column.columnDef.meta?.align === "right";
                          return (
                            <td
                              key={cell.id}
                              className={cn(
                                "min-w-0 px-[var(--space-cell-x)] py-[var(--space-cell-y)]",
                                alignRight && "text-right",
                              )}
                            >
                              <table.FlexRender cell={cell} />
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      </PageBody>

      <AccountCreateModal
        open={createOpen}
        onOpenChange={(nextOpen) => {
          setCreateOpen(nextOpen);
          if (!nextOpen) {
            setCreatePathPrefix(undefined);
          }
        }}
        existingPaths={existingPaths}
        baseCurrency={baseCurrency}
        defaultAccountType={typeFilter === "ALL" ? "Asset" : typeFilter}
        initialPathPrefix={createPathPrefix}
      />

      <AccountInspectorDrawer
        accountId={editingAccountId}
        initialAccount={editingAccount}
        baseCurrency={baseCurrency}
        onClose={() => setEditingAccountId(null)}
      />
    </PageFrame>
  );
}
