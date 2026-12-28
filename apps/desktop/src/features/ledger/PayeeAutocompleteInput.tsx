import { useQuery } from "@tanstack/react-query";
import { Popover as PopoverPrimitive } from "radix-ui";
import { type KeyboardEvent, useId, useMemo, useState } from "react";
import { Input, type InputProps } from "@/components/ui/Input";
import { findNextNavIndex } from "@/components/ui/listNav";
import { useDebouncedValue } from "@/hooks/useDebouncedValue";
import { FinncaIpcError } from "@/lib/api";
import { commands } from "@/lib/bindings";
import { payeesQueryKey } from "@/lib/queryKeys";
import { useSessionStore } from "@/stores/sessionStore";

export interface PayeeAutocompleteInputProps extends Omit<InputProps, "onChange" | "value"> {
  value: string;
  onValueChange: (value: string) => void;
}

export function PayeeAutocompleteInput({
  value,
  onValueChange,
  disabled,
  placeholder = "Counterparty",
  onFocus,
  onBlur,
  onKeyDown,
  ...props
}: PayeeAutocompleteInputProps) {
  const session = useSessionStore((state) => state.session);
  const listboxId = useId();
  const [open, setOpen] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState(-1);

  const debouncedQuery = useDebouncedValue(value.trim(), 120);

  const payeesQuery = useQuery({
    queryKey: payeesQueryKey(session?.vaultId, debouncedQuery),
    enabled: Boolean(session) && open,
    queryFn: async () => {
      const result = await commands.listPayees(
        debouncedQuery.length > 0 ? debouncedQuery : null,
        12,
      );
      if (result.status === "error") {
        if (result.error.code === "VaultLocked") {
          throw new FinncaIpcError(result.error);
        }
        return [];
      }
      return result.data;
    },
  });

  const suggestions = useMemo(() => {
    const items = payeesQuery.data ?? [];
    const normalized = value.trim().toLowerCase();
    if (!normalized) {
      return items;
    }
    return items.filter(
      (item) => item.toLowerCase().includes(normalized) && item.toLowerCase() !== normalized,
    );
  }, [payeesQuery.data, value]);

  const showMenu = open && !disabled && suggestions.length > 0;
  const activeOptionId =
    showMenu && highlightedIndex >= 0 && highlightedIndex < suggestions.length
      ? `${listboxId}-option-${highlightedIndex}`
      : undefined;

  const handleSelectSuggestion = (payeeName: string) => {
    onValueChange(payeeName);
    setOpen(false);
    setHighlightedIndex(-1);
  };

  const handleInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (showMenu) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        setHighlightedIndex((prev) =>
          findNextNavIndex(suggestions, prev, event.key === "ArrowDown" ? 1 : -1),
        );
        return;
      }
      if (event.key === "Enter" && highlightedIndex >= 0) {
        const chosen = suggestions[highlightedIndex];
        if (chosen) {
          event.preventDefault();
          handleSelectSuggestion(chosen);
          return;
        }
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        return;
      }
      if (event.key === "Tab") {
        setOpen(false);
      }
    }
    onKeyDown?.(event);
  };

  return (
    <PopoverPrimitive.Root open={showMenu} onOpenChange={setOpen}>
      <PopoverPrimitive.Anchor asChild>
        <div className="relative">
          <Input
            {...props}
            value={value}
            disabled={disabled}
            placeholder={placeholder}
            role="combobox"
            aria-expanded={showMenu}
            aria-controls={listboxId}
            aria-autocomplete="list"
            aria-activedescendant={activeOptionId}
            onFocus={(event) => {
              setOpen(true);
              onFocus?.(event);
            }}
            onBlur={(event) => {
              setOpen(false);
              setHighlightedIndex(-1);
              onBlur?.(event);
            }}
            onChange={(event) => {
              onValueChange(event.target.value);
              setOpen(true);
              setHighlightedIndex(-1);
            }}
            onKeyDown={handleInputKeyDown}
          />
        </div>
      </PopoverPrimitive.Anchor>

      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          align="start"
          sideOffset={4}
          onEscapeKeyDown={(event) => event.stopPropagation()}
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}
          className="finnca-popover z-[var(--z-popover)] max-h-48 w-[var(--radix-popover-trigger-width)] overflow-y-auto rounded-xs border border-hairline-strong bg-elevated p-1 shadow-popover focus:outline-none"
        >
          <div id={listboxId} role="listbox" aria-label="Payee suggestions">
            {suggestions.map((suggestion, index) => {
              const active = index === highlightedIndex;
              return (
                <button
                  key={suggestion}
                  id={`${listboxId}-option-${index}`}
                  type="button"
                  role="option"
                  tabIndex={-1}
                  aria-selected={active}
                  onMouseDown={(event) => event.preventDefault()}
                  onMouseEnter={() => setHighlightedIndex(index)}
                  onClick={() => handleSelectSuggestion(suggestion)}
                  className={
                    active
                      ? "flex w-full cursor-pointer items-center rounded-xs bg-hover px-2 py-1 text-left text-xs text-ink"
                      : "flex w-full cursor-pointer items-center rounded-xs px-2 py-1 text-left text-xs text-ink-secondary hover:bg-hover hover:text-ink"
                  }
                >
                  <span className="truncate">{suggestion}</span>
                </button>
              );
            })}
          </div>
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}
