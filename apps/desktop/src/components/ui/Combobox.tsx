import { Check, ChevronsUpDown, Search, X } from "lucide-react";
import { Popover as PopoverPrimitive } from "radix-ui";
import { type KeyboardEvent, useId, useMemo, useRef, useState } from "react";
import { cn } from "@/lib/cn";
import { findFirstNavIndex, handleListNavigationKeyDown } from "./listNav";

export interface ComboboxOption {
  value: string;
  label: string;
  badge?: string;
  description?: string;
  keywords?: string[];
  disabled?: boolean;
}

export interface ComboboxProps {
  options: ComboboxOption[];
  value?: string;
  onValueChange: (value: string) => void;
  placeholder?: string;
  searchPlaceholder?: string;
  emptyMessage?: string;
  disabled?: boolean;
  invalid?: boolean;
  compactSelected?: boolean;
  id?: string;
  ariaLabel?: string;
  ariaDescribedBy?: string;
  className?: string;
  contentClassName?: string;
}

function filterComboboxOptions(options: ComboboxOption[], query: string): ComboboxOption[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) {
    return options;
  }
  return options.filter((option) => {
    if (option.value.toLowerCase().includes(normalized)) return true;
    if (option.label.toLowerCase().includes(normalized)) return true;
    if (option.badge?.toLowerCase().includes(normalized)) return true;
    if (option.description?.toLowerCase().includes(normalized)) return true;
    return option.keywords?.some((kw) => kw.toLowerCase().includes(normalized)) ?? false;
  });
}

function findInitialHighlightedIndex(options: ComboboxOption[], selectedValue?: string): number {
  if (selectedValue !== undefined) {
    const selectedIdx = options.findIndex(
      (option) => option.value === selectedValue && !option.disabled,
    );
    if (selectedIdx >= 0) {
      return selectedIdx;
    }
  }
  return findFirstNavIndex(options, (option) => Boolean(option.disabled));
}

export function Combobox({
  options,
  value,
  onValueChange,
  placeholder = "Select an option...",
  searchPlaceholder = "Filter by code or name...",
  emptyMessage = "No matching options",
  disabled = false,
  invalid = false,
  compactSelected = false,
  id,
  ariaLabel,
  ariaDescribedBy,
  className,
  contentClassName,
}: ComboboxProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [highlightedIndex, setHighlightedIndex] = useState(-1);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const optionRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const instanceId = useId();
  const listboxId = `${instanceId}-listbox`;

  const getOptionId = (index: number): string => `${instanceId}-option-${index}`;

  const selectedOption = useMemo(
    () => options.find((option) => option.value === value),
    [options, value],
  );

  const filteredOptions = useMemo(() => filterComboboxOptions(options, query), [options, query]);

  const activeIndex =
    highlightedIndex >= 0 &&
    highlightedIndex < filteredOptions.length &&
    !filteredOptions[highlightedIndex]?.disabled
      ? highlightedIndex
      : -1;

  const activeDescendantId = open && activeIndex >= 0 ? getOptionId(activeIndex) : undefined;

  const handleOpenChange = (nextOpen: boolean) => {
    if (nextOpen && !open) {
      setHighlightedIndex(findInitialHighlightedIndex(filteredOptions, value));
    } else if (!nextOpen && open) {
      setQuery("");
      setHighlightedIndex(-1);
    }
    setOpen(nextOpen);
  };

  const updateQuery = (nextQuery: string) => {
    setQuery(nextQuery);
    const nextFiltered = filterComboboxOptions(options, nextQuery);
    setHighlightedIndex(findFirstNavIndex(nextFiltered, (option) => Boolean(option.disabled)));
  };

  const moveHighlight = (nextIndex: number) => {
    setHighlightedIndex(nextIndex);
    const targetOption = nextIndex >= 0 ? filteredOptions[nextIndex] : undefined;
    if (targetOption) {
      optionRefs.current.get(targetOption.value)?.scrollIntoView?.({ block: "nearest" });
    }
  };

  const selectOption = (option: ComboboxOption) => {
    if (option.disabled) return;
    onValueChange(option.value);
    handleOpenChange(false);
  };

  const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    handleListNavigationKeyDown(event, {
      items: filteredOptions,
      activeIndex,
      isDisabled: (option) => Boolean(option.disabled),
      onMove: moveHighlight,
      onSelect: selectOption,
      onClose: () => handleOpenChange(false),
      stopEscapePropagation: true,
    });
  };

  return (
    <PopoverPrimitive.Root open={open} onOpenChange={handleOpenChange}>
      <PopoverPrimitive.Trigger asChild>
        <button
          id={id}
          type="button"
          aria-expanded={open}
          aria-haspopup="listbox"
          aria-controls={open ? listboxId : undefined}
          aria-label={ariaLabel}
          aria-describedby={ariaDescribedBy}
          aria-invalid={invalid || undefined}
          disabled={disabled}
          className={cn(
            "flex h-8 w-full items-center justify-between gap-2 rounded-xs border bg-canvas px-2.5 text-left text-body transition-colors duration-fast cursor-pointer",
            invalid
              ? "border-negative focus-visible:border-negative focus-visible:ring-2 focus-visible:ring-negative/35"
              : "border-hairline-strong hover:border-ink-subtle focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/35",
            "focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50",
            className,
          )}
        >
          {selectedOption ? (
            <span className="flex min-w-0 items-center gap-2">
              {selectedOption.badge && (
                <span className="shrink-0 rounded-xs border border-hairline-strong bg-elevated px-1.5 py-0.5 font-mono text-caption leading-none text-accent tabular-nums">
                  {selectedOption.badge}
                </span>
              )}
              {(!compactSelected || !selectedOption.badge) && (
                <span className="truncate text-ink">{selectedOption.label}</span>
              )}
            </span>
          ) : (
            <span className="truncate text-ink-muted">{placeholder}</span>
          )}
          <ChevronsUpDown aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-muted" />
        </button>
      </PopoverPrimitive.Trigger>

      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          align="start"
          sideOffset={4}
          onEscapeKeyDown={(event) => event.stopPropagation()}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            searchInputRef.current?.focus();
            const initialOption = activeIndex >= 0 ? filteredOptions[activeIndex] : undefined;
            if (initialOption) {
              optionRefs.current.get(initialOption.value)?.scrollIntoView?.({ block: "nearest" });
            }
          }}
          className={cn(
            "finnca-popover z-[var(--z-popover)] w-[var(--radix-popover-trigger-width)] min-w-[240px] origin-[var(--radix-popover-content-transform-origin)] rounded-xs border border-hairline-strong bg-elevated text-ink shadow-popover focus:outline-none",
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
              aria-label={searchPlaceholder}
              className="w-full min-w-0 bg-transparent text-xs text-ink placeholder:text-ink-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/35 rounded-xs"
            />
            {query.length > 0 && (
              <button
                type="button"
                aria-label="Clear filter"
                onClick={() => {
                  updateQuery("");
                  searchInputRef.current?.focus();
                }}
                className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-xs text-ink-muted hover:bg-hover hover:text-ink cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                <X aria-hidden="true" className="h-3 w-3" />
              </button>
            )}
          </div>

          <div id={listboxId} role="listbox" className="max-h-60 overflow-y-auto p-1">
            {filteredOptions.length === 0 ? (
              <div className="px-2.5 py-4 text-center text-xs text-ink-muted">{emptyMessage}</div>
            ) : (
              filteredOptions.map((option, index) => {
                const isSelected = option.value === value;
                const isHighlighted = index === activeIndex;
                return (
                  <button
                    key={option.value}
                    ref={(node) => {
                      if (node) {
                        optionRefs.current.set(option.value, node);
                      } else {
                        optionRefs.current.delete(option.value);
                      }
                    }}
                    id={getOptionId(index)}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    disabled={option.disabled}
                    onMouseEnter={() => {
                      if (!option.disabled) {
                        setHighlightedIndex(index);
                      }
                    }}
                    onClick={() => selectOption(option)}
                    className={cn(
                      "flex w-full items-center justify-between gap-2 rounded-xs px-2 py-1.5 text-left text-xs transition-colors duration-micro cursor-pointer",
                      isHighlighted ? "bg-hover text-ink" : "text-ink-secondary",
                      option.disabled && "pointer-events-none opacity-45",
                    )}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      {option.badge && (
                        <span className="w-10 shrink-0 font-mono text-label font-medium text-ink tabular-nums">
                          {option.badge}
                        </span>
                      )}
                      <span className="min-w-0">
                        <span className="block truncate text-ink">{option.label}</span>
                        {option.description && (
                          <span className="block truncate font-mono text-caption text-ink-muted">
                            {option.description}
                          </span>
                        )}
                      </span>
                    </span>
                    {isSelected && (
                      <Check aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-accent" />
                    )}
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
