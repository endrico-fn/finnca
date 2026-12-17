import { useQuery } from "@tanstack/react-query";
import {
  createColumnHelper,
  createSortedRowModel,
  rowSortingFeature,
  type SortingState,
  sortFn_alphanumeric,
  sortFn_basic,
  sortFn_text,
  tableFeatures,
  useTable,
} from "@tanstack/react-table";
import {
  measureElement as defaultMeasureElement,
  observeElementRect as defaultObserveElementRect,
  useVirtualizer,
} from "@tanstack/react-virtual";
import { ArrowDown, ArrowUp, ArrowUpDown, FolderKanban, Search, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { PageBody, PageFrame, PageHeader, PageToolbar } from "@/components/shell";
import {
  AccountPathDisplay,
  Badge,
  Button,
  Input,
  Panel,
  Status,
  Tabs,
  TabsList,
  TabsTrigger,
} from "@/components/ui";
import { type AccountListItem, type AccountType, type CurrencyDef, commands } from "@/lib/bindings";
import { cn } from "@/lib/cn";
import { currenciesCatalogQueryKey, fetchCurrenciesFromIpc } from "@/lib/currencies";
import { formatFinncaError, formatMinorMoney } from "@/lib/format";
import { matchesFuzzyPath } from "@/lib/pathFilter";
import { useSessionStore } from "@/stores/sessionStore";
import { useUiStore } from "@/stores/uiStore";
import { AccountCreateModal } from "./AccountCreateModal";
import { AccountInspectorDrawer } from "./AccountInspectorDrawer";
import {
  type BalanceSortValue,
  compareBalanceSortValues,
  computeSortableBalanceValue,
  formatBaseEquivalent,
  getAccountTypeMeta,
  USER_ACCOUNT_TYPES,
  type UserAccountType,
} from "./accountMeta";
import { accountListQueryKey } from "./queryKeys";

export interface AccountsPageProps {
  baseCurrency?: string;
  onOpenEntry?: (entryId: string) => void;
}

type TypeFilterValue = "ALL" | UserAccountType;

const GRID_COLUMNS = "minmax(240px, 2.5fr) 104px 92px minmax(150px, 1.3fr) 114px 96px";
const FALLBACK_VIEWPORT_RECT = { width: 960, height: 600 };

const accountsTableFeatures = tableFeatures({
  rowSortingFeature,
  sortedRowModel: createSortedRowModel(),
  sortFns: {
    alphanumeric: sortFn_alphanumeric,
    basic: sortFn_basic,
    text: sortFn_text,
  },
  columnMeta: {} as { align?: "left" | "right" },
});

const columnHelper = createColumnHelper<typeof accountsTableFeatures, AccountListItem>();

/**
 * Flat searchable, sortable, virtualized Chart of Accounts directory with zero tree UI.
 */
export function AccountsPage({ baseCurrency: propBaseCurrency, onOpenEntry }: AccountsPageProps) {
  const session = useSessionStore((state) => state.session);
  const sessionBaseCurrency = session?.baseCurrency ?? "";
  const baseCurrency = propBaseCurrency ?? sessionBaseCurrency;
  const privacyMode = useUiStore((state) => state.privacyMode);
  const createAccountRequestNonce = useUiStore((state) => state.createAccountRequestNonce);
  const pendingCreateAccount = useUiStore((state) => state.pendingCreateAccount);
  const clearCreateAccountRequest = useUiStore((state) => state.clearCreateAccountRequest);

  const [typeFilter, setTypeFilter] = useState<TypeFilterValue>("ALL");
  const [searchQuery, setSearchQuery] = useState("");
  const [includeArchived, setIncludeArchived] = useState(false);
  const [includeSystem, setIncludeSystem] = useState(false);
  const [sorting, setSorting] = useState<SortingState>([{ id: "path", desc: false }]);
  const [selectedAccountId, setSelectedAccountId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);

  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const lastCreateNonceRef = useRef(createAccountRequestNonce);

  useEffect(() => {
    if (pendingCreateAccount || createAccountRequestNonce !== lastCreateNonceRef.current) {
      lastCreateNonceRef.current = createAccountRequestNonce;
      if (pendingCreateAccount) {
        clearCreateAccountRequest();
      }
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
      columnHelper.columns([
        columnHelper.accessor((row) => row.path, {
          id: "path",
          header: "Account Path",
          sortFn: "alphanumeric",
          cell: (info) => {
            const account = info.row.original;
            return (
              <div className="min-w-0">
                <div className="flex min-w-0 items-center gap-1.5">
                  <AccountPathDisplay path={account.path} className="min-w-0 flex-1" />
                  {account.isSystem && (
                    <Badge tone="info" mono size="xs" className="shrink-0">
                      FX SYSTEM
                    </Badge>
                  )}
                </div>
                {account.description.trim().length > 0 && (
                  <p className="mt-0.5 truncate text-[11px] text-ink-muted">
                    {account.description}
                  </p>
                )}
              </div>
            );
          },
        }),
        columnHelper.accessor((row) => row.accountType, {
          id: "accountType",
          header: "Type",
          sortFn: "text",
          cell: (info) => {
            const meta = getAccountTypeMeta(info.getValue() as AccountType);
            return (
              <Badge tone={meta.badgeTone} size="xs">
                {meta.label}
              </Badge>
            );
          },
        }),
        columnHelper.accessor((row) => row.currencyCode ?? "MULTI", {
          id: "currencyCode",
          header: "Currency",
          sortFn: "alphanumeric",
          cell: (info) => {
            const code = info.row.original.currencyCode;
            return (
              <Badge tone={code ? "neutral" : "accent"} mono size="xs">
                {code ?? "MULTI"}
              </Badge>
            );
          },
        }),
        columnHelper.accessor((row) => computeSortableBalanceValue(row.balances, baseCurrency), {
          id: "balance",
          header: "Balance",
          sortFn: (rowA, rowB, columnId) =>
            compareBalanceSortValues(
              rowA.getValue(columnId) as BalanceSortValue,
              rowB.getValue(columnId) as BalanceSortValue,
            ),
          meta: { align: "right" },
          cell: (info) => {
            const account = info.row.original;
            if (account.balances.length === 0) {
              return (
                <span className="font-mono text-xs text-ink-muted tabular-nums">
                  {privacyMode ? "••••••" : "—"}
                </span>
              );
            }

            return (
              <div className="flex flex-col items-end gap-0.5">
                {account.balances.map((balance) => {
                  const baseEq = formatBaseEquivalent(
                    balance,
                    baseCurrency,
                    baseCurrencyDef,
                    privacyMode,
                  );
                  return (
                    <div key={balance.currencyCode} className="text-right leading-tight">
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
                        <div className="font-mono text-[10px] text-ink-muted tabular-nums">
                          {baseEq}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            );
          },
        }),
        columnHelper.accessor((row) => row.lastActivityDate ?? "", {
          id: "lastActivityDate",
          header: "Last Activity",
          sortFn: "alphanumeric",
          cell: (info) => {
            const date = info.row.original.lastActivityDate;
            return (
              <span className="font-mono text-xs text-ink-muted tabular-nums">{date ?? "—"}</span>
            );
          },
        }),
        columnHelper.accessor((row) => (row.isArchived ? 1 : 0), {
          id: "status",
          header: "Status",
          sortFn: "basic",
          cell: (info) => {
            const archived = info.row.original.isArchived;
            return (
              <Status
                tone={archived ? "neutral" : "positive"}
                label={archived ? "Archived" : "Active"}
              />
            );
          },
        }),
      ]),
    [baseCurrency, baseCurrencyDef, privacyMode],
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
    initialRect: FALLBACK_VIEWPORT_RECT,
    observeElementRect: (instance, cb) =>
      defaultObserveElementRect(instance, (rect) => {
        cb(rect.height > 0 || rect.width > 0 ? rect : FALLBACK_VIEWPORT_RECT);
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
      return 44 + (hasDescription ? 16 : 0) + extraCurrencies * 20 + (hasBaseEq ? 14 : 0);
    },
    overscan: 8,
  });

  const virtualItems = rowVirtualizer.getVirtualItems();

  const selectedAccount = useMemo(
    () => allAccounts.find((account) => account.id === selectedAccountId) ?? null,
    [allAccounts, selectedAccountId],
  );

  const hasActiveFilters =
    typeFilter !== "ALL" || searchQuery.trim().length > 0 || includeArchived || includeSystem;

  const clearAllFilters = () => {
    setTypeFilter("ALL");
    setSearchQuery("");
    setIncludeArchived(false);
    setIncludeSystem(false);
  };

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
            Flat colon-delimited chart of accounts with native multi-currency balances.
          </p>
        </div>

        <Button type="button" variant="primary" size="xs" onClick={() => setCreateOpen(true)}>
          + New Account
        </Button>
      </PageHeader>

      <PageToolbar
        className="py-2"
        innerClassName="flex flex-wrap items-center justify-between gap-2.5"
      >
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
                    className="inline-flex h-4 w-4 items-center justify-center rounded-xs text-ink-muted hover:text-ink cursor-pointer"
                  >
                    <X aria-hidden="true" className="h-3 w-3" />
                  </button>
                ) : undefined
              }
            />
          </div>

          <Button
            type="button"
            variant={includeArchived ? "secondary" : "ghost"}
            size="sm"
            aria-pressed={includeArchived}
            onClick={() => setIncludeArchived((prev) => !prev)}
            className={
              includeArchived ? "border-accent-border bg-accent-subtle text-ink" : undefined
            }
          >
            Show Archived
          </Button>

          <Button
            type="button"
            variant={includeSystem ? "secondary" : "ghost"}
            size="sm"
            aria-pressed={includeSystem}
            onClick={() => setIncludeSystem((prev) => !prev)}
            className={includeSystem ? "border-accent-border bg-accent-subtle text-ink" : undefined}
          >
            Show FX Clearing
          </Button>
        </div>
      </PageToolbar>

      <PageBody scroll="none">
        <Panel className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {accountsQuery.isError ? (
            <div
              role="alert"
              className="flex items-center justify-between gap-3 bg-negative-subtle px-4 py-3 text-xs text-negative"
            >
              <span>
                {accountsQuery.error instanceof Error
                  ? accountsQuery.error.message
                  : "Failed to load chart of accounts."}
              </span>
              <Button size="xs" variant="secondary" onClick={() => void accountsQuery.refetch()}>
                Retry
              </Button>
            </div>
          ) : accountsQuery.isLoading ? (
            <div className="flex min-h-[240px] flex-1 items-center justify-center px-4 py-12 text-center font-mono text-xs text-ink-muted">
              Loading chart of accounts...
            </div>
          ) : filteredAccounts.length === 0 ? (
            <div className="flex min-h-[240px] flex-1 flex-col items-center justify-center px-6 py-12 text-center">
              <FolderKanban
                aria-hidden="true"
                className="mb-2.5 h-5 w-5 text-ink-muted"
                strokeWidth={1.5}
              />
              <p className="text-xs font-medium text-ink">
                {hasActiveFilters ? "No accounts match the active filter" : "No accounts in vault"}
              </p>
              <p className="mt-1 max-w-sm text-[11px] text-ink-muted">
                {hasActiveFilters
                  ? "Try clearing your fuzzy path query or switching root classification tabs."
                  : "Create your first flat colon-delimited account to start recording balanced postings."}
              </p>
              <div className="mt-4 flex items-center gap-2">
                {hasActiveFilters ? (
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
                )}
              </div>
            </div>
          ) : (
            <div ref={scrollContainerRef} className="min-h-[240px] flex-1 overflow-auto">
              <table className="grid w-full min-w-[796px] border-collapse text-left">
                <thead className="sticky top-0 z-10 grid border-b border-hairline bg-elevated">
                  {table.getHeaderGroups().map((headerGroup) => (
                    <tr
                      key={headerGroup.id}
                      className="grid items-center"
                      style={{ gridTemplateColumns: GRID_COLUMNS }}
                    >
                      {headerGroup.headers.map((header) => {
                        const sortState = header.column.getIsSorted();
                        const alignRight = header.column.columnDef.meta?.align === "right";
                        const ariaSort =
                          sortState === "asc"
                            ? "ascending"
                            : sortState === "desc"
                              ? "descending"
                              : "none";

                        return (
                          <th
                            key={header.id}
                            aria-sort={ariaSort}
                            className={cn(
                              "px-3 py-2 font-mono text-[10px] font-medium uppercase tracking-wider text-ink-muted select-none",
                              alignRight && "text-right",
                            )}
                          >
                            <button
                              type="button"
                              onClick={header.column.getToggleSortingHandler()}
                              className={cn(
                                "inline-flex items-center gap-1 transition-colors hover:text-ink cursor-pointer",
                                alignRight && "flex-row-reverse",
                              )}
                            >
                              <span>
                                {header.isPlaceholder ? null : <table.FlexRender header={header} />}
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
                    const isSelected = row.original.id === selectedAccountId;

                    return (
                      <tr
                        key={row.id}
                        data-index={virtualRow.index}
                        ref={rowVirtualizer.measureElement}
                        tabIndex={0}
                        aria-selected={isSelected}
                        onClick={() => setSelectedAccountId(row.original.id)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter" || event.key === " ") {
                            event.preventDefault();
                            setSelectedAccountId(row.original.id);
                          }
                        }}
                        className={cn(
                          "absolute top-0 left-0 grid w-full items-center border-b border-hairline transition-colors duration-75 cursor-pointer",
                          "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-accent",
                          isSelected ? "bg-active" : "hover:bg-hover/60",
                          row.original.isArchived && "opacity-70",
                        )}
                        style={{
                          gridTemplateColumns: GRID_COLUMNS,
                          transform: `translateY(${virtualRow.start}px)`,
                        }}
                      >
                        {row.getAllCells().map((cell) => {
                          const alignRight = cell.column.columnDef.meta?.align === "right";
                          return (
                            <td
                              key={cell.id}
                              className={cn("min-w-0 px-3 py-2.5", alignRight && "text-right")}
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
        onOpenChange={setCreateOpen}
        existingPaths={existingPaths}
        baseCurrency={baseCurrency}
        defaultAccountType={typeFilter === "ALL" ? "Asset" : typeFilter}
        onCreated={(created) => setSelectedAccountId(created.id)}
      />

      <AccountInspectorDrawer
        accountId={selectedAccountId}
        initialAccount={selectedAccount}
        baseCurrency={baseCurrency}
        currenciesByCode={currenciesByCode}
        onClose={() => setSelectedAccountId(null)}
        onOpenEntry={onOpenEntry}
      />
    </PageFrame>
  );
}
