import { Filter, RotateCcw, Search, X } from "lucide-react";
import { useId, useMemo } from "react";
import {
  Badge,
  Button,
  DateInput,
  Input,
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

  const filterContent = (
    <div className="flex flex-wrap items-center gap-2">
      <div className="min-w-[170px] flex-1">
        <Input
          inputSize="sm"
          value={value.search}
          onChange={(event) => updateField("search", event.target.value)}
          placeholder="Search entries..."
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

      <div className="w-36">
        <Input
          inputSize="sm"
          mono
          list={prefixDatalistId}
          value={value.accountPathPrefix}
          onChange={(event) => updateField("accountPathPrefix", event.target.value)}
          placeholder="Path prefix..."
          aria-label="Account path prefix"
        />
        <datalist id={prefixDatalistId}>
          {pathSuggestions.map((prefix) => (
            <option key={prefix} value={prefix} />
          ))}
        </datalist>
      </div>

      <div className="w-24">
        <Select
          value={value.currencyCode}
          onValueChange={(nextCurrency) => updateField("currencyCode", nextCurrency)}
        >
          <SelectTrigger aria-label="Filter by currency" className="h-7 px-2 text-xs">
            <SelectValue placeholder="Currency" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL_SELECT_SENTINEL}>All</SelectItem>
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
        <TabsList variant="segmented" aria-label="Entry status filter" className="h-7 p-0.5">
          <TabsTrigger value="ALL" className="h-6 px-2 text-[11px]">
            All
          </TabsTrigger>
          <TabsTrigger value="Draft" className="h-6 px-2 text-[11px]">
            Draft
          </TabsTrigger>
          <TabsTrigger value="Posted" className="h-6 px-2 text-[11px]">
            Posted
          </TabsTrigger>
          <TabsTrigger value="Reversed" className="h-6 px-2 text-[11px]">
            Reversed
          </TabsTrigger>
        </TabsList>
      </Tabs>

      <div className="w-24">
        <Select value={value.tagName} onValueChange={(nextTag) => updateField("tagName", nextTag)}>
          <SelectTrigger aria-label="Filter by tag" className="h-7 px-2 text-xs">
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

      <div className="flex items-center gap-1">
        <div className="w-[124px]">
          <DateInput
            inputSize="sm"
            value={value.dateFrom}
            onValueChange={(nextDate) => updateField("dateFrom", nextDate)}
            placeholder="YYYY-MM-DD"
            ariaLabel="From date"
            containerClassName="w-full"
          />
        </div>
        <span className="font-mono text-[10px] text-ink-muted">–</span>
        <div className="w-[124px]">
          <DateInput
            inputSize="sm"
            value={value.dateTo}
            onValueChange={(nextDate) => updateField("dateTo", nextDate)}
            placeholder="YYYY-MM-DD"
            ariaLabel="To date"
            containerClassName="w-full"
          />
        </div>
      </div>

      {activeCount > 0 && (
        <div className="flex items-center gap-1.5">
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
        </div>
      )}
    </div>
  );

  return filterContent;
}
