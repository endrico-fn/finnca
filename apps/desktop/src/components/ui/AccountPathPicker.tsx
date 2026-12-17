import * as PopoverPrimitive from "@radix-ui/react-popover";
import { Check, ChevronsUpDown, Search, X } from "lucide-react";
import { type KeyboardEvent, useId, useMemo, useRef, useState } from "react";
import type { AccountListItem, AccountType } from "@/lib/bindings";
import { cn } from "@/lib/cn";
import { matchesFuzzyPath } from "@/lib/pathFilter";
import { AccountPathDisplay } from "./AccountPathDisplay";
import { Badge } from "./Badge";

export interface AccountPathPickerProps {
  accounts: readonly AccountListItem[];
  value: string;
  onValueChange: (accountId: string) => void;
  allowedTypes?: readonly AccountType[];
  excludeAccountIds?: readonly string[];
  includeArchived?: boolean;
  includeSystem?: boolean;
  placeholder?: string;
  searchPlaceholder?: string;
  emptyMessage?: string;
  disabled?: boolean;
  invalid?: boolean;
  id?: string;
  ariaLabel?: string;
  className?: string;
  contentClassName?: string;
}

function filterAccountsByQuery(
  accounts: readonly AccountListItem[],
  query: string,
): AccountListItem[] {
  const trimmed = query.trim();
  if (trimmed.length === 0) {
    return [...accounts];
  }
  const lowerQuery = trimmed.toLowerCase();
  return accounts.filter(
    (account) =>
      matchesFuzzyPath(account.path, trimmed) ||
      (account.description.length > 0 && account.description.toLowerCase().includes(lowerQuery)),
  );
}

function findInitialIndex(accounts: readonly AccountListItem[], selectedId: string): number {
  if (accounts.length === 0) {
    return -1;
  }
  if (selectedId.length > 0) {
    const selectedIndex = accounts.findIndex((account) => account.id === selectedId);
    if (selectedIndex >= 0) {
      return selectedIndex;
    }
  }
  return 0;
}

/**
 * Searchable flat-path account picker using colon-prefix fuzzy filtering
 * (`a:b:bca`) and full keyboard navigation without nested tree UI.
 */
export function AccountPathPicker({
  accounts,
  value,
  onValueChange,
  allowedTypes,
  excludeAccountIds,
  includeArchived = false,
  includeSystem = false,
  placeholder = "Select account...",
  searchPlaceholder = "Filter accounts (e.g. a:b:bca or wise)...",
  emptyMessage = "No matching accounts",
  disabled = false,
  invalid = false,
  id,
  ariaLabel,
  className,
  contentClassName,
}: AccountPathPickerProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [highlightedIndex, setHighlightedIndex] = useState(-1);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const optionRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const instanceId = useId();
  const listboxId = `${instanceId}-listbox`;

  const getOptionId = (index: number): string => `${instanceId}-option-${index}`;

  const eligibleAccounts = useMemo(() => {
    const excludedSet = excludeAccountIds ? new Set(excludeAccountIds) : null;
    const allowedSet = allowedTypes && allowedTypes.length > 0 ? new Set(allowedTypes) : null;

    return accounts.filter((account) => {
      if (!includeArchived && account.isArchived) {
        return false;
      }
      if (!includeSystem && account.isSystem) {
        return false;
      }
      if (allowedSet && !allowedSet.has(account.accountType)) {
        return false;
      }
      if (excludedSet?.has(account.id)) {
        return false;
      }
      return true;
    });
  }, [accounts, allowedTypes, excludeAccountIds, includeArchived, includeSystem]);

  const selectedAccount = useMemo(
    () => accounts.find((account) => account.id === value),
    [accounts, value],
  );

  const filteredAccounts = useMemo(
    () => filterAccountsByQuery(eligibleAccounts, query),
    [eligibleAccounts, query],
  );

  const activeIndex =
    highlightedIndex >= 0 && highlightedIndex < filteredAccounts.length ? highlightedIndex : -1;

  const activeDescendantId = open && activeIndex >= 0 ? getOptionId(activeIndex) : undefined;

  const handleOpenChange = (nextOpen: boolean) => {
    if (nextOpen && !open) {
      setHighlightedIndex(findInitialIndex(filteredAccounts, value));
    } else if (!nextOpen && open) {
      setQuery("");
      setHighlightedIndex(-1);
    }
    setOpen(nextOpen);
  };

  const updateQuery = (nextQuery: string) => {
    setQuery(nextQuery);
    const nextFiltered = filterAccountsByQuery(eligibleAccounts, nextQuery);
    setHighlightedIndex(nextFiltered.length > 0 ? 0 : -1);
  };

  const moveHighlight = (nextIndex: number) => {
    setHighlightedIndex(nextIndex);
    const targetAccount = nextIndex >= 0 ? filteredAccounts[nextIndex] : undefined;
    if (targetAccount) {
      optionRefs.current.get(targetAccount.id)?.scrollIntoView?.({ block: "nearest" });
    }
  };

  const selectAccount = (account: AccountListItem) => {
    onValueChange(account.id);
    handleOpenChange(false);
  };

  const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      handleOpenChange(false);
      return;
    }

    if (filteredAccounts.length === 0) {
      return;
    }

    switch (event.key) {
      case "ArrowDown": {
        event.preventDefault();
        const nextIndex = activeIndex < 0 ? 0 : (activeIndex + 1) % filteredAccounts.length;
        moveHighlight(nextIndex);
        break;
      }
      case "ArrowUp": {
        event.preventDefault();
        const prevIndex = activeIndex <= 0 ? filteredAccounts.length - 1 : activeIndex - 1;
        moveHighlight(prevIndex);
        break;
      }
      case "Home": {
        event.preventDefault();
        moveHighlight(0);
        break;
      }
      case "End": {
        event.preventDefault();
        moveHighlight(filteredAccounts.length - 1);
        break;
      }
      case "Enter": {
        event.preventDefault();
        const activeAccount = activeIndex >= 0 ? filteredAccounts[activeIndex] : undefined;
        if (activeAccount) {
          selectAccount(activeAccount);
        }
        break;
      }
      default:
        break;
    }
  };

  return (
    <PopoverPrimitive.Root open={open} onOpenChange={handleOpenChange}>
      <PopoverPrimitive.Trigger asChild>
        <button
          id={id}
          type="button"
          role="combobox"
          aria-expanded={open}
          aria-haspopup="listbox"
          aria-controls={open ? listboxId : undefined}
          aria-activedescendant={activeDescendantId}
          aria-label={ariaLabel}
          aria-invalid={invalid || undefined}
          disabled={disabled}
          className={cn(
            "flex h-8 w-full items-center justify-between gap-2 rounded-xs border bg-canvas px-2.5 text-left text-[13px] transition-colors duration-100 cursor-pointer",
            invalid
              ? "border-negative focus-visible:border-negative"
              : "border-hairline-strong hover:border-ink-subtle focus-visible:border-accent",
            "focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50",
            className,
          )}
        >
          {selectedAccount ? (
            <span className="flex min-w-0 flex-1 items-center gap-2">
              <Badge tone={selectedAccount.currencyCode ? "neutral" : "accent"} mono size="xs">
                {selectedAccount.currencyCode ?? "MULTI"}
              </Badge>
              <AccountPathDisplay path={selectedAccount.path} compact className="min-w-0 flex-1" />
            </span>
          ) : (
            <span className="truncate text-ink-subtle">{placeholder}</span>
          )}
          <ChevronsUpDown aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-muted" />
        </button>
      </PopoverPrimitive.Trigger>

      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          align="start"
          sideOffset={4}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            searchInputRef.current?.focus();
            const initialAccount = activeIndex >= 0 ? filteredAccounts[activeIndex] : undefined;
            if (initialAccount) {
              optionRefs.current.get(initialAccount.id)?.scrollIntoView?.({ block: "nearest" });
            }
          }}
          className={cn(
            "finnca-popover z-50 w-[var(--radix-popover-trigger-width)] min-w-[300px] origin-[var(--radix-popover-content-transform-origin)] rounded-xs border border-hairline-strong bg-elevated text-ink shadow-popover focus:outline-none",
            contentClassName,
          )}
        >
          <div className="flex items-center gap-2 border-b border-hairline px-2.5 py-2">
            <Search aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-muted" />
            <input
              ref={searchInputRef}
              type="text"
              role="combobox"
              aria-expanded={open}
              aria-autocomplete="list"
              aria-controls={listboxId}
              aria-activedescendant={activeDescendantId}
              value={query}
              onChange={(event) => updateQuery(event.target.value)}
              onKeyDown={handleSearchKeyDown}
              placeholder={searchPlaceholder}
              aria-label="Filter accounts"
              className="w-full min-w-0 bg-transparent font-mono text-xs text-ink placeholder:text-ink-subtle focus:outline-none"
            />
            {query.length > 0 && (
              <button
                type="button"
                aria-label="Clear filter"
                onClick={() => {
                  updateQuery("");
                  searchInputRef.current?.focus();
                }}
                className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-xs text-ink-muted hover:text-ink cursor-pointer"
              >
                <X aria-hidden="true" className="h-3 w-3" />
              </button>
            )}
          </div>

          <div
            id={listboxId}
            role="listbox"
            aria-label={ariaLabel ?? "Account options"}
            className="max-h-64 overflow-y-auto p-1"
          >
            {filteredAccounts.length === 0 ? (
              <div className="px-2.5 py-4 text-center text-xs text-ink-muted">{emptyMessage}</div>
            ) : (
              filteredAccounts.map((account, index) => {
                const isSelected = account.id === value;
                const isHighlighted = index === activeIndex;
                return (
                  <button
                    key={account.id}
                    ref={(node) => {
                      if (node) {
                        optionRefs.current.set(account.id, node);
                      } else {
                        optionRefs.current.delete(account.id);
                      }
                    }}
                    id={getOptionId(index)}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    onMouseEnter={() => setHighlightedIndex(index)}
                    onClick={() => selectAccount(account)}
                    className={cn(
                      "flex w-full items-center justify-between gap-2 rounded-xs px-2 py-1.5 text-left text-xs transition-colors duration-75 cursor-pointer",
                      isHighlighted ? "bg-hover text-ink" : "text-ink-secondary",
                    )}
                  >
                    <span className="min-w-0 flex-1">
                      <AccountPathDisplay path={account.path} className="block" />
                      {account.description.trim().length > 0 && (
                        <span className="mt-0.5 block truncate text-[11px] text-ink-muted">
                          {account.description}
                        </span>
                      )}
                    </span>

                    <span className="flex shrink-0 items-center gap-1.5">
                      <Badge
                        tone={account.currencyCode ? "neutral" : "accent"}
                        mono
                        size="xs"
                        className={account.currencyCode ? "bg-canvas" : undefined}
                      >
                        {account.currencyCode ?? "MULTI"}
                      </Badge>
                      {isSelected && (
                        <Check aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-accent" />
                      )}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}
