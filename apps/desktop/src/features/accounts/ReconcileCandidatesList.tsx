import { Badge, Button } from "@/components/ui";
import type { ReconciliationCandidatePosting } from "@/lib/bindings";
import { cn } from "@/lib/cn";
import { formatMinorMoney } from "@/lib/format";

export interface ReconcileCandidatesListProps {
  candidatePostings: readonly ReconciliationCandidatePosting[];
  selectedPostingIds: ReadonlySet<string>;
  allCandidatesSelected: boolean;
  privacyMode: boolean;
  disabled: boolean;
  onTogglePosting: (postingId: string) => void;
  onToggleAll: () => void;
}

export function ReconcileCandidatesList({
  candidatePostings,
  selectedPostingIds,
  allCandidatesSelected,
  privacyMode,
  disabled,
  onTogglePosting,
  onToggleAll,
}: ReconcileCandidatesListProps) {
  return (
    <div className="overflow-hidden rounded-xs border border-hairline bg-canvas">
      <div className="flex items-center justify-between gap-2 border-b border-hairline bg-elevated px-3 py-2">
        <span className="font-mono text-[10px] font-medium uppercase tracking-wider text-ink-muted">
          Candidate Postings ({candidatePostings.length})
        </span>
        {candidatePostings.length > 0 && (
          <Button type="button" variant="ghost" size="xs" onClick={onToggleAll} disabled={disabled}>
            {allCandidatesSelected ? "Deselect All" : "Select All"}
          </Button>
        )}
      </div>

      {candidatePostings.length === 0 ? (
        <div className="px-4 py-8 text-center text-xs text-ink-muted">
          No unreconciled postings remain for this account. Enter the ending balance matching your
          last reconciled balance to close a zero-delta statement.
        </div>
      ) : (
        <div className="max-h-60 divide-y divide-hairline overflow-y-auto">
          {candidatePostings.map((posting) => {
            const checked = selectedPostingIds.has(posting.postingId);
            const title =
              posting.description.trim() ||
              posting.payee.trim() ||
              posting.memo.trim() ||
              "Journal entry";

            return (
              <label
                key={posting.postingId}
                className={cn(
                  "flex cursor-pointer items-center justify-between gap-3 px-3 py-2 text-xs transition-colors",
                  checked ? "bg-accent-subtle/40" : "hover:bg-hover/50",
                )}
              >
                <div className="flex min-w-0 flex-1 items-center gap-2.5">
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => onTogglePosting(posting.postingId)}
                    disabled={disabled}
                    aria-label={`Select posting ${posting.entryDate} ${title}`}
                    className="h-3.5 w-3.5 rounded-xs border-hairline-strong bg-surface accent-accent"
                  />
                  <span className="shrink-0 font-mono text-[11px] text-ink-muted tabular-nums">
                    {posting.entryDate}
                  </span>
                  <span className="min-w-0 flex-1 truncate font-medium text-ink">{title}</span>
                  {posting.payee.trim() && posting.payee.trim() !== title && (
                    <span className="hidden truncate text-[11px] text-ink-muted sm:inline">
                      {posting.payee}
                    </span>
                  )}
                  <Badge
                    tone={posting.reconcileState === "Cleared" ? "accent" : "neutral"}
                    size="xs"
                  >
                    {posting.reconcileState}
                  </Badge>
                </div>

                <span
                  className={cn(
                    "shrink-0 font-mono text-xs font-medium tabular-nums",
                    privacyMode
                      ? "text-ink"
                      : posting.amountMinor < 0
                        ? "text-negative"
                        : "text-positive",
                  )}
                >
                  {formatMinorMoney(posting.amountMinor, posting.exponent, posting.symbol, {
                    showSign: true,
                    privacyBlur: privacyMode,
                  })}
                </span>
              </label>
            );
          })}
        </div>
      )}
    </div>
  );
}
