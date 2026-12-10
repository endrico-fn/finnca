import { Filter, RotateCcw, Search, X } from "lucide-react";
import { useId, useMemo } from "react";
import {
  Badge,
  Button,
  Input,
  Panel,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Tabs,
  TabsList,
  TabsTrigger,
} from "@/components/ui";
import type {
  AccountListItem,
  CurrencyDef,
  JournalStatus,
  LedgerQueryFilter_Serialize,
  TagItem,
} from "@/lib/bindings";
import { extractPathPrefixes } from "@/lib/pathFilter";

export interface LedgerFilterState {
  search: string;
  accountPathPrefix: string;
  currencyCode: string;
  status: JournalStatus | "ALL";
  tagName: string;
  dateFrom: string;
  dateTo: string;
}

const ALL_SELECT_SENTINEL = "__ALL__";

export const DEFAULT_LEDGER_FILTER: LedgerFilterState = {
  search: "",
  accountPathPrefix: "",
  currencyCode: ALL_SELECT_SENTINEL,
  status: "ALL",
  tagName: ALL_SELECT_SENTINEL,
  dateFrom: "",
  dateTo: "",
};

/**
 * Counts how many non-default filter facets are currently active.
 */
export function countActiveLedgerFilters(filter: LedgerFilterState): number {
  let count = 0;
  if (filter.search.trim().length > 0) count += 1;
  if (filter.accountPathPrefix.trim().length > 0) count += 1;
  if (filter.currencyCode !== ALL_SELECT_SENTINEL) count += 1;
  if (filter.status !== "ALL") count += 1;
  if (filter.tagName !== ALL_SELECT_SENTINEL) count += 1;
  if (filter.dateFrom.trim().length > 0) count += 1;
  if (filter.dateTo.trim().length > 0) count += 1;
  return count;
}

/**
 * Serializes UI filter state into the IPC `LedgerQueryFilter` contract.
 */
export function toLedgerQueryFilter(
  filter: LedgerFilterState,
  limit: number,
  offset: number,
): LedgerQueryFilter_Serialize {
  const search = filter.search.trim();
  const accountPathPrefix = filter.accountPathPrefix.trim();
  const dateFrom = filter.dateFrom.trim();
  const dateTo = filter.dateTo.trim();

  return {
    search: search.length > 0 ? search : null,
    accountPathPrefix: accountPathPrefix.length > 0 ? accountPathPrefix : null,
    currencyCode: filter.currencyCode !== ALL_SELECT_SENTINEL ? filter.currencyCode : null,
    status: filter.status !== "ALL" ? filter.status : null,
    reconcileState: null,
    tagName: filter.tagName !== ALL_SELECT_SENTINEL ? filter.tagName : null,
    dateFrom: dateFrom.length > 0 ? dateFrom : null,
    dateTo: dateTo.length > 0 ? dateTo : null,
    limit,
    offset,
  };
}

export interface LedgerFilterBarProps {
  value: LedgerFilterState;
  onChange: (next: LedgerFilterState) => void;
  accounts: readonly AccountListItem[];
  currencies: readonly CurrencyDef[];
  tags: readonly TagItem[];
}

/**
 * Compact utilitarian multi-facet ledger filter strip supporting search,
 * account path prefixes, currency, lifecycle status, date range, and tags.
 */
export function LedgerFilterBar({
  value,
  onChange,
  accounts,
  currencies,
  tags,
}: LedgerFilterBarProps) {
  const prefixDatalistId = useId();
  const activeCount = countActiveLedgerFilters(value);

  const pathSuggestions = useMemo(() => {
    const accountPaths = accounts.filter((a) => !a.isSystem).map((a) => a.path);
    const prefixes = extractPathPrefixes(accountPaths);
    return Array.from(new Set([...prefixes, ...accountPaths])).sort((a, b) => a.localeCompare(b));
  }, [accounts]);

  const updateField = <K extends keyof LedgerFilterState>(
    field: K,
    fieldValue: LedgerFilterState[K],
  ) => {
    onChange({
      ...value,
      [field]: fieldValue,
    });
  };

  return (
    <Panel className="px-3 py-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-[200px] flex-1">
          <Input
            inputSize="sm"
            value={value.search}
            onChange={(event) => updateField("search", event.target.value)}
            placeholder="Search description, payee, ref, memo, path..."
            aria-label="Search ledger entries"
            leadingSlot={<Search aria-hidden="true" className="h-3.5 w-3.5" />}
            trailingSlot={
              value.search.length > 0 ? (
                <button
                  type="button"
                  aria-label="Clear search"
                  onClick={() => updateField("search", "")}
                  className="inline-flex h-4 w-4 items-center justify-center rounded-xs text-ink-muted hover:text-ink cursor-pointer"
                >
                  <X aria-hidden="true" className="h-3 w-3" />
                </button>
              ) : undefined
            }
          />
        </div>

        <div className="w-44">
          <Input
            inputSize="sm"
            mono
            list={prefixDatalistId}
            value={value.accountPathPrefix}
            onChange={(event) => updateField("accountPathPrefix", event.target.value)}
            placeholder="Path prefix (Assets:Bank)"
            aria-label="Account path prefix"
          />
          <datalist id={prefixDatalistId}>
            {pathSuggestions.map((prefix) => (
              <option key={prefix} value={prefix} />
            ))}
          </datalist>
        </div>

        <div className="w-32">
          <Select
            value={value.currencyCode}
            onValueChange={(nextCurrency) => updateField("currencyCode", nextCurrency)}
          >
            <SelectTrigger aria-label="Filter by currency" className="h-7 text-xs">
              <SelectValue placeholder="Currency" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL_SELECT_SENTINEL}>All currencies</SelectItem>
              {currencies.map((currency) => (
                <SelectItem key={currency.code} value={currency.code}>
                  {currency.code}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <Tabs
          value={value.status}
          onValueChange={(nextStatus) => updateField("status", nextStatus as JournalStatus | "ALL")}
        >
          <TabsList variant="segmented" aria-label="Entry status filter">
            <TabsTrigger value="ALL">All</TabsTrigger>
            <TabsTrigger value="Draft">Draft</TabsTrigger>
            <TabsTrigger value="Posted">Posted</TabsTrigger>
            <TabsTrigger value="Reversed">Reversed</TabsTrigger>
          </TabsList>
        </Tabs>

        <div className="w-32">
          <Select
            value={value.tagName}
            onValueChange={(nextTag) => updateField("tagName", nextTag)}
          >
            <SelectTrigger aria-label="Filter by tag" className="h-7 text-xs">
              <SelectValue placeholder="Tag" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL_SELECT_SENTINEL}>All tags</SelectItem>
              {tags.map((tag) => (
                <SelectItem key={tag.id} value={tag.name}>
                  #{tag.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="flex items-center gap-1.5">
          <div className="w-28">
            <Input
              inputSize="sm"
              mono
              value={value.dateFrom}
              onChange={(event) => updateField("dateFrom", event.target.value)}
              placeholder="From YYYY-MM-DD"
              aria-label="From date"
            />
          </div>
          <span className="font-mono text-[10px] text-ink-muted">→</span>
          <div className="w-28">
            <Input
              inputSize="sm"
              mono
              value={value.dateTo}
              onChange={(event) => updateField("dateTo", event.target.value)}
              placeholder="To YYYY-MM-DD"
              aria-label="To date"
            />
          </div>
        </div>

        <div className="ml-auto flex items-center gap-1.5">
          {activeCount > 0 && (
            <>
              <Badge tone="accent" mono size="xs">
                <Filter aria-hidden="true" className="h-2.5 w-2.5" />
                <span>{activeCount} active</span>
              </Badge>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                leftIcon={<RotateCcw className="h-3 w-3" />}
                onClick={() => onChange(DEFAULT_LEDGER_FILTER)}
              >
                Reset
              </Button>
            </>
          )}
        </div>
      </div>
    </Panel>
  );
}
