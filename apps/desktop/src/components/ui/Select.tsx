import * as PopoverPrimitive from "@radix-ui/react-popover";
import * as SelectPrimitive from "@radix-ui/react-select";
import { Check, ChevronDown, ChevronsUpDown, Search, X } from "lucide-react";
import {
  type ComponentPropsWithRef,
  type KeyboardEvent,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { cn } from "@/lib/cn";

export const Select = SelectPrimitive.Root;
export const SelectGroup = SelectPrimitive.Group;
export const SelectValue = SelectPrimitive.Value;

export interface SelectTriggerProps extends ComponentPropsWithRef<typeof SelectPrimitive.Trigger> {
  invalid?: boolean;
}

/**
 * Crisp 1px-bordered trigger button for standard Radix `Select`.
 */
export function SelectTrigger({
  invalid = false,
  className,
  children,
  ...props
}: SelectTriggerProps) {
  return (
    <SelectPrimitive.Trigger
      aria-invalid={invalid || undefined}
      className={cn(
        "flex h-8 w-full items-center justify-between gap-2 rounded-xs border bg-canvas px-2.5 text-[13px] text-ink transition-colors duration-100 cursor-pointer",
        invalid
          ? "border-negative focus:border-negative"
          : "border-hairline-strong hover:border-ink-subtle focus:border-accent",
        "focus:outline-none data-[placeholder]:text-ink-subtle disabled:cursor-not-allowed disabled:opacity-50",
        className,
      )}
      {...props}
    >
      <span className="truncate">{children}</span>
      <SelectPrimitive.Icon asChild>
        <ChevronDown aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-muted" />
      </SelectPrimitive.Icon>
    </SelectPrimitive.Trigger>
  );
}

export type SelectContentProps = ComponentPropsWithRef<typeof SelectPrimitive.Content>;

/**
 * Elevated dropdown list surface for Radix `Select`.
 */
export function SelectContent({
  className,
  children,
  position = "popper",
  sideOffset = 4,
  ...props
}: SelectContentProps) {
  return (
    <SelectPrimitive.Portal>
      <SelectPrimitive.Content
        position={position}
        sideOffset={sideOffset}
        className={cn(
          "finnca-popover z-50 max-h-64 min-w-[8rem] origin-[var(--radix-select-content-transform-origin)] overflow-hidden rounded-xs border border-hairline-strong bg-elevated text-ink shadow-popover",
          position === "popper" && "w-[var(--radix-select-trigger-width)]",
          className,
        )}
        {...props}
      >
        <SelectPrimitive.Viewport className="p-1">{children}</SelectPrimitive.Viewport>
      </SelectPrimitive.Content>
    </SelectPrimitive.Portal>
  );
}

export type SelectLabelProps = ComponentPropsWithRef<typeof SelectPrimitive.Label>;

/**
 * Monospace section heading inside `SelectContent`.
 */
export function SelectLabel({ className, ...props }: SelectLabelProps) {
  return (
    <SelectPrimitive.Label
      className={cn(
        "px-2 py-1 font-mono text-[10px] font-medium uppercase tracking-wider text-ink-muted",
        className,
      )}
      {...props}
    />
  );
}

export type SelectItemProps = ComponentPropsWithRef<typeof SelectPrimitive.Item>;

/**
 * Selectable option item inside `SelectContent`.
 */
export function SelectItem({ className, children, ...props }: SelectItemProps) {
  return (
    <SelectPrimitive.Item
      className={cn(
        "relative flex w-full items-center justify-between gap-2 rounded-xs py-1.5 pr-7 pl-2 text-xs text-ink outline-none select-none cursor-pointer",
        "data-[highlighted]:bg-hover data-[disabled]:pointer-events-none data-[disabled]:opacity-45",
        className,
      )}
      {...props}
    >
      <SelectPrimitive.ItemText>{children}</SelectPrimitive.ItemText>
      <span className="absolute right-2 flex h-3.5 w-3.5 items-center justify-center">
        <SelectPrimitive.ItemIndicator>
          <Check aria-hidden="true" className="h-3.5 w-3.5 text-accent" />
        </SelectPrimitive.ItemIndicator>
      </span>
    </SelectPrimitive.Item>
  );
}

export type SelectSeparatorProps = ComponentPropsWithRef<typeof SelectPrimitive.Separator>;

/**
 * Hairline divider inside `SelectContent`.
 */
export function SelectSeparator({ className, ...props }: SelectSeparatorProps) {
  return (
    <SelectPrimitive.Separator className={cn("my-1 h-px bg-hairline", className)} {...props} />
  );
}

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
  id?: string;
  ariaLabel?: string;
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

function findFirstEnabledIndex(options: ComboboxOption[]): number {
  return options.findIndex((option) => !option.disabled);
}

function findLastEnabledIndex(options: ComboboxOption[]): number {
  for (let i = options.length - 1; i >= 0; i -= 1) {
    if (!options[i]?.disabled) {
      return i;
    }
  }
  return -1;
}

function findNextEnabledIndex(
  options: ComboboxOption[],
  currentIndex: number,
  direction: 1 | -1,
): number {
  if (options.length === 0) {
    return -1;
  }

  const start =
    currentIndex >= 0 && currentIndex < options.length ? currentIndex : direction === 1 ? -1 : 0;

  for (let step = 1; step <= options.length; step += 1) {
    const candidate = (start + direction * step + options.length) % options.length;
    if (!options[candidate]?.disabled) {
      return candidate;
    }
  }

  return -1;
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
  return findFirstEnabledIndex(options);
}

/**
 * Searchable popover combobox tailored for ISO-4217 currencies and long account catalogs.
 */
export function Combobox({
  options,
  value,
  onValueChange,
  placeholder = "Select an option...",
  searchPlaceholder = "Filter by code or name...",
  emptyMessage = "No matching options",
  disabled = false,
  invalid = false,
  id,
  ariaLabel,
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
    setHighlightedIndex(findFirstEnabledIndex(nextFiltered));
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
    if (filteredOptions.length === 0) {
      if (event.key === "Escape") {
        event.preventDefault();
        handleOpenChange(false);
      }
      return;
    }

    switch (event.key) {
      case "ArrowDown": {
        event.preventDefault();
        moveHighlight(findNextEnabledIndex(filteredOptions, activeIndex, 1));
        break;
      }
      case "ArrowUp": {
        event.preventDefault();
        moveHighlight(findNextEnabledIndex(filteredOptions, activeIndex, -1));
        break;
      }
      case "Home": {
        event.preventDefault();
        moveHighlight(findFirstEnabledIndex(filteredOptions));
        break;
      }
      case "End": {
        event.preventDefault();
        moveHighlight(findLastEnabledIndex(filteredOptions));
        break;
      }
      case "Enter": {
        event.preventDefault();
        const activeOption = activeIndex >= 0 ? filteredOptions[activeIndex] : undefined;
        if (activeOption) {
          selectOption(activeOption);
        }
        break;
      }
      case "Escape": {
        event.preventDefault();
        handleOpenChange(false);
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
          {selectedOption ? (
            <span className="flex min-w-0 items-center gap-2">
              {selectedOption.badge && (
                <span className="shrink-0 rounded-xs border border-hairline-strong bg-elevated px-1.5 py-0.5 font-mono text-[10px] leading-none text-accent tabular-nums">
                  {selectedOption.badge}
                </span>
              )}
              <span className="truncate text-ink">{selectedOption.label}</span>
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
            const initialOption = activeIndex >= 0 ? filteredOptions[activeIndex] : undefined;
            if (initialOption) {
              optionRefs.current.get(initialOption.value)?.scrollIntoView?.({ block: "nearest" });
            }
          }}
          className={cn(
            "finnca-popover z-50 w-[var(--radix-popover-trigger-width)] min-w-[240px] origin-[var(--radix-popover-content-transform-origin)] rounded-xs border border-hairline-strong bg-elevated text-ink shadow-popover focus:outline-none",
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
              className="w-full min-w-0 bg-transparent text-xs text-ink placeholder:text-ink-subtle focus:outline-none"
            />
            {query.length > 0 && (
              <button
                type="button"
                aria-label="Clear filter"
                onClick={() => {
                  updateQuery("");
                  searchInputRef.current?.focus();
                }}
                className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-xs text-ink-muted hover:text-ink"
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
                      "flex w-full items-center justify-between gap-2 rounded-xs px-2 py-1.5 text-left text-xs transition-colors duration-75 cursor-pointer",
                      isHighlighted ? "bg-hover text-ink" : "text-ink-secondary",
                      option.disabled && "pointer-events-none opacity-45",
                    )}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      {option.badge && (
                        <span className="w-10 shrink-0 font-mono text-[11px] font-medium text-ink tabular-nums">
                          {option.badge}
                        </span>
                      )}
                      <span className="min-w-0">
                        <span className="block truncate text-ink">{option.label}</span>
                        {option.description && (
                          <span className="block truncate font-mono text-[10px] text-ink-muted">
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
