import { Plus, X } from "lucide-react";
import { type ChangeEvent, type KeyboardEvent, useMemo, useRef, useState } from "react";
import type { TagItem } from "@/lib/bindings";
import { cn } from "@/lib/cn";
import { Badge, type BadgeTone } from "./Badge";

export interface TagInputProps {
  value: readonly string[];
  onChange: (next: string[]) => void;
  suggestions?: readonly TagItem[];
  placeholder?: string;
  disabled?: boolean;
  id?: string;
  ariaLabel?: string;
  className?: string;
}

const VALID_TONES = new Set<BadgeTone>([
  "neutral",
  "accent",
  "positive",
  "negative",
  "warning",
  "info",
]);

function resolveTagTone(tagName: string, suggestions: readonly TagItem[]): BadgeTone {
  const lower = tagName.toLowerCase();
  const match = suggestions.find((item) => item.name.toLowerCase() === lower);
  if (match && VALID_TONES.has(match.colorToken as BadgeTone)) {
    return match.colorToken as BadgeTone;
  }
  return "neutral";
}

function appendUniqueTags(existing: readonly string[], candidates: readonly string[]): string[] {
  const next = [...existing];
  const seen = new Set(existing.map((tag) => tag.toLowerCase()));

  for (const raw of candidates) {
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
      continue;
    }
    const lower = trimmed.toLowerCase();
    if (seen.has(lower)) {
      continue;
    }
    seen.add(lower);
    next.push(trimmed);
  }

  return next;
}

export function TagInput({
  value,
  onChange,
  suggestions = [],
  placeholder = "Add tag...",
  disabled = false,
  id,
  ariaLabel,
  className,
}: TagInputProps) {
  const [draft, setDraft] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  const commitCandidates = (candidates: readonly string[]) => {
    const next = appendUniqueTags(value, candidates);
    if (next.length !== value.length) {
      onChange(next);
    }
  };

  const handleInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const nextRaw = event.target.value;
    if (nextRaw.includes(",")) {
      const segments = nextRaw.split(",");
      const trailing = segments.pop() ?? "";
      commitCandidates(segments);
      setDraft(trailing);
      return;
    }
    setDraft(nextRaw);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (disabled) {
      return;
    }

    if (event.key === "Enter") {
      if (draft.trim().length > 0) {
        event.preventDefault();
        commitCandidates([draft]);
        setDraft("");
      }
      return;
    }

    if (event.key === ",") {
      event.preventDefault();
      if (draft.trim().length > 0) {
        commitCandidates([draft]);
      }
      setDraft("");
      return;
    }

    if (event.key === "Backspace" && draft.length === 0 && value.length > 0) {
      event.preventDefault();
      onChange(value.slice(0, -1));
    }
  };

  const removeTag = (targetTag: string) => {
    if (disabled) {
      return;
    }
    onChange(value.filter((tag) => tag !== targetTag));
  };

  const visibleSuggestions = useMemo(() => {
    if (suggestions.length === 0) {
      return [];
    }
    const activeLower = new Set(value.map((tag) => tag.toLowerCase()));
    const query = draft.trim().toLowerCase();

    return suggestions
      .filter((item) => {
        const lowerName = item.name.toLowerCase();
        if (activeLower.has(lowerName)) {
          return false;
        }
        return query.length === 0 || lowerName.includes(query);
      })
      .slice(0, 8);
  }, [draft, suggestions, value]);

  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <div
        className={cn(
          "flex min-h-8 flex-wrap items-center gap-1.5 rounded-xs border border-hairline-strong bg-canvas px-2 py-1 transition-colors duration-fast",
          "focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/35",
          disabled && "cursor-not-allowed bg-surface opacity-50",
        )}
      >
        {value.map((tag) => (
          <Badge
            key={tag}
            tone={resolveTagTone(tag, suggestions)}
            mono
            size="xs"
            className="gap-1 pr-1"
          >
            <span>{tag}</span>
            <button
              type="button"
              disabled={disabled}
              aria-label={`Remove tag ${tag}`}
              onClick={(event) => {
                event.stopPropagation();
                removeTag(tag);
              }}
              className="inline-flex h-4 w-4 items-center justify-center rounded-xs text-current/75 transition-colors hover:bg-hover hover:text-ink disabled:pointer-events-none cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              <X aria-hidden="true" className="h-2.5 w-2.5" />
            </button>
          </Badge>
        ))}

        <input
          ref={inputRef}
          id={id}
          type="text"
          value={draft}
          disabled={disabled}
          onChange={handleInputChange}
          onKeyDown={handleKeyDown}
          placeholder={value.length === 0 ? placeholder : ""}
          aria-label={ariaLabel ?? (id ? undefined : "Entry tags")}
          className="h-6 min-w-[96px] flex-1 bg-transparent font-mono text-xs text-ink placeholder:text-ink-muted focus:outline-none disabled:cursor-not-allowed"
        />
      </div>

      {!disabled && visibleSuggestions.length > 0 && (
        <fieldset className="m-0 flex flex-wrap items-center gap-1 border-0 p-0">
          <legend className="sr-only">Tag suggestions</legend>
          {visibleSuggestions.map((suggestion) => (
            <button
              key={suggestion.id}
              type="button"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                commitCandidates([suggestion.name]);
                setDraft("");
                inputRef.current?.focus();
              }}
              className="inline-flex min-h-6 cursor-pointer items-center gap-1 rounded-xs border border-hairline bg-surface px-2 py-0.5 font-mono text-caption text-ink-muted transition-colors duration-micro hover:border-hairline-strong hover:bg-hover hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              <Plus aria-hidden="true" className="h-2.5 w-2.5 text-accent" />
              <span>{suggestion.name}</span>
            </button>
          ))}
        </fieldset>
      )}
    </div>
  );
}
