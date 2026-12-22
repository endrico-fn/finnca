import {
  createColumnHelper,
  createSortedRowModel,
  rowSortingFeature,
  sortFn_alphanumeric,
  sortFn_basic,
  sortFn_text,
  tableFeatures,
} from "@tanstack/react-table";
import { FolderPlus, Pencil } from "lucide-react";
import { AccountPathDisplay, Badge, Button, Status } from "@/components/ui";
import type { AccountListItem, AccountType, CurrencyDef } from "@/lib/bindings";
import { cn } from "@/lib/cn";
import { formatDisplayDate } from "@/lib/dates";
import { formatMinorMoney } from "@/lib/format";
import { PRIVACY_MASK } from "@/lib/money";
import {
  type BalanceSortValue,
  compareBalanceSortValues,
  computeSortableBalanceValue,
  formatBaseEquivalent,
  getAccountTypeMeta,
} from "./accountMeta";

export const ACCOUNTS_GRID_COLUMNS =
  "minmax(240px, 2.4fr) 104px 92px minmax(150px, 1.3fr) 114px 96px 76px";
export const ACCOUNTS_FALLBACK_VIEWPORT_RECT = { width: 960, height: 600 };

export const accountsTableFeatures = tableFeatures({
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

export function buildAccountsColumns(
  baseCurrency: string,
  baseCurrencyDef: CurrencyDef | undefined,
  privacyMode: boolean,
  dateFormat: string,
  onCreateSubaccount?: (account: AccountListItem) => void,
  onEditAccount?: (account: AccountListItem) => void,
) {
  return columnHelper.columns([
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
              {account.isPlaceholder && (
                <Badge tone="neutral" mono size="xs" className="shrink-0">
                  GROUP
                </Badge>
              )}
              {account.childCount > 0 && (
                <Badge tone="accent" mono size="xs" className="shrink-0">
                  {account.childCount} sub
                </Badge>
              )}
              {account.isSystem && (
                <Badge tone="info" mono size="xs" className="shrink-0">
                  FX SYSTEM
                </Badge>
              )}
            </div>
            {account.description.trim().length > 0 && (
              <p className="mt-0.5 truncate text-label text-ink-muted">{account.description}</p>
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
    columnHelper.accessor((row) => row.currencyCode ?? (row.isPlaceholder ? "GROUP" : "MULTI"), {
      id: "currencyCode",
      header: "Currency",
      sortFn: "alphanumeric",
      cell: (info) => {
        const code = info.row.original.currencyCode;
        if (!code && info.row.original.isPlaceholder) {
          return (
            <Badge tone="neutral" mono size="xs">
              GROUP
            </Badge>
          );
        }
        return (
          <Badge tone={code ? "neutral" : "accent"} mono size="xs">
            {code ?? "MULTI"}
          </Badge>
        );
      },
    }),
    columnHelper.accessor(
      (row) => {
        const effectiveBalances =
          row.childCount > 0 && row.rollupBalances.length > 0 ? row.rollupBalances : row.balances;
        return computeSortableBalanceValue(effectiveBalances, baseCurrency);
      },
      {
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
          const isRollup = account.childCount > 0 && account.rollupBalances.length > 0;
          const displayedBalances = isRollup ? account.rollupBalances : account.balances;

          if (displayedBalances.length === 0) {
            return (
              <span className="font-mono text-xs text-ink-muted tabular-nums">
                {privacyMode ? PRIVACY_MASK : "—"}
              </span>
            );
          }

          return (
            <div className="flex flex-col items-end gap-0.5">
              {displayedBalances.map((balance) => {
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
                      <div className="font-mono text-caption text-ink-muted tabular-nums">
                        {baseEq}
                      </div>
                    )}
                  </div>
                );
              })}
              {isRollup && (
                <div className="font-mono text-caption uppercase tracking-wider text-accent">
                  {displayedBalances.length > 1 &&
                  account.rollupBaseTotalMinor !== null &&
                  account.rollupBaseTotalMinor !== undefined &&
                  baseCurrencyDef
                    ? `Rollup ≈ ${formatMinorMoney(
                        account.rollupBaseTotalMinor,
                        baseCurrencyDef.exponent,
                        baseCurrencyDef.symbol,
                        { privacyBlur: privacyMode },
                      )}`
                    : "Rollup"}
                </div>
              )}
            </div>
          );
        },
      },
    ),
    columnHelper.accessor((row) => row.lastActivityDate ?? "", {
      id: "lastActivityDate",
      header: "Last Activity",
      sortFn: "alphanumeric",
      cell: (info) => {
        const date = info.row.original.lastActivityDate;
        return (
          <span className="font-mono text-xs text-ink-muted tabular-nums">
            {formatDisplayDate(date, dateFormat)}
          </span>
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
    columnHelper.display({
      id: "actions",
      header: "",
      enableSorting: false,
      meta: { align: "right" },
      cell: (info) => {
        const account = info.row.original;
        const canAddSubaccount = !account.isSystem && account.path.split(":").length < 8;
        return (
          <div className="flex items-center justify-end gap-1">
            {canAddSubaccount && (
              <Button
                type="button"
                variant="icon"
                size="xs"
                aria-label={`Add subaccount under ${account.path}`}
                title="Add Subaccount"
                onClick={(event) => {
                  event.stopPropagation();
                  onCreateSubaccount?.(account);
                }}
              >
                <FolderPlus aria-hidden="true" className="h-3.5 w-3.5" />
              </Button>
            )}
            <Button
              type="button"
              variant="icon"
              size="xs"
              aria-label={`Edit account ${account.path}`}
              title="Edit Account"
              onClick={(event) => {
                event.stopPropagation();
                onEditAccount?.(account);
              }}
            >
              <Pencil aria-hidden="true" className="h-3.5 w-3.5" />
            </Button>
          </div>
        );
      },
    }),
  ]);
}
