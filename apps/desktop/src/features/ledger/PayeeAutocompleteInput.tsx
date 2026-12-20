import { useQuery } from "@tanstack/react-query";
import { type KeyboardEvent, useEffect, useId, useMemo, useRef, useState } from "react";
import { Input, type InputProps } from "@/components/ui/Input";
import { findNextNavIndex } from "@/components/ui/listNav";
import { useDebouncedValue } from "@/hooks/useDebouncedValue";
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
  const containerRef = useRef<HTMLDivElement>(null);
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

  useEffect(() => {
    if (!open) {
      return;
    }
    const handlePointerDown = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    window.addEventListener("mousedown", handlePointerDown);
    return () => window.removeEventListener("mousedown", handlePointerDown);
  }, [open]);

  const handleSelectSuggestion = (payeeName: string) => {
    onValueChange(payeeName);
    setOpen(false);
    setHighlightedIndex(-1);
  };

  const handleInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (open && suggestions.length > 0) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        setHighlightedIndex((prev) =>
          findNextNavIndex(suggestions, prev, event.key === "ArrowDown" ? 1 : -1),
        );
        return;
      }
      if (event.key === "Enter" && highlightedIndex >= 0 && highlightedIndex < suggestions.length) {
        event.preventDefault();
        const chosen = suggestions[highlightedIndex];
        if (chosen) {
          handleSelectSuggestion(chosen);
          return;
        }
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setOpen(false);
        return;
      }
    }
    onKeyDown?.(event);
  };

  const showMenu = open && !disabled && suggestions.length > 0;

  return (
    <div ref={containerRef} className="relative">
      <Input
        {...props}
        value={value}
        disabled={disabled}
        placeholder={placeholder}
        role="combobox"
        aria-expanded={showMenu}
        aria-controls={listboxId}
        aria-autocomplete="list"
        onFocus={(event) => {
          setOpen(true);
          onFocus?.(event);
        }}
        onBlur={(event) => {
          onBlur?.(event);
        }}
        onChange={(event) => {
          onValueChange(event.target.value);
          setOpen(true);
          setHighlightedIndex(-1);
        }}
        onKeyDown={handleInputKeyDown}
      />

      {showMenu && (
        <div
          id={listboxId}
          role="listbox"
          className="finnca-popover absolute top-full right-0 left-0 z-50 mt-1 max-h-48 overflow-y-auto rounded-xs border border-hairline-strong bg-elevated p-1 shadow-popover"
        >
          {suggestions.map((suggestion, index) => {
            const active = index === highlightedIndex;
            return (
              <button
                key={suggestion}
                type="button"
                role="option"
                aria-selected={active}
                onMouseDown={(event) => {
                  event.preventDefault();
                  handleSelectSuggestion(suggestion);
                }}
                onMouseEnter={() => setHighlightedIndex(index)}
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
      )}
    </div>
  );
}
