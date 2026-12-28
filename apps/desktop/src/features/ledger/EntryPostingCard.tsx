import { Check, Lock } from "lucide-react";
import { AccountPathDisplay, Badge, type BadgeTone, Button } from "@/components/ui";
import type { PostingDetail_Serialize, ReconcileState } from "@/lib/bindings";
import { cn } from "@/lib/cn";
import { formatMinorMoney } from "@/lib/format";

const RECONCILE_BADGE_MAP: Record<ReconcileState, { label: string; tone: BadgeTone }> = {
  Uncleared: { label: "Uncleared", tone: "neutral" },
  Cleared: { label: "Cleared", tone: "accent" },
  Reconciled: { label: "Reconciled", tone: "positive" },
};

export interface EntryPostingCardProps {
  posting: PostingDetail_Serialize;
  entryStatus?: "Draft" | "Posted" | "Reversed";
  privacyMode: boolean;
  isBusy: boolean;
  isToggling: boolean;
  onToggleReconcile: (postingId: string, currentState: ReconcileState) => void;
}

export function EntryPostingCard({
  posting,
  entryStatus,
  privacyMode,
  isBusy,
  isToggling,
  onToggleReconcile,
}: EntryPostingCardProps) {
  const isDebit = posting.amountMinor > 0;
  const debitText = isDebit
    ? formatMinorMoney(posting.amountMinor, posting.exponent, posting.symbol, {
        privacyBlur: privacyMode,
      })
    : "—";
  const creditText = !isDebit
    ? formatMinorMoney(-posting.amountMinor, posting.exponent, posting.symbol, {
        privacyBlur: privacyMode,
      })
    : "—";
  const reconcileMeta = RECONCILE_BADGE_MAP[posting.reconcileState];
  const isReconciled = posting.reconcileState === "Reconciled";

  return (
    <div
      className={cn(
        "rounded-xs border px-2.5 py-2",
        posting.isSystemAccount ? "border-info-border bg-canvas/50" : "border-hairline bg-canvas",
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <AccountPathDisplay path={posting.accountPath} compact className="min-w-0" />
            {posting.isSystemAccount && (
              <Badge tone="info" mono size="xs">
                FX CLEARING
              </Badge>
            )}
          </div>
          {posting.memo.trim().length > 0 && (
            <p className="mt-0.5 truncate text-label text-ink-muted">{posting.memo}</p>
          )}
        </div>

        <Badge tone="neutral" mono size="xs" className="shrink-0">
          {posting.currencyCode}
        </Badge>
      </div>

      <div className="mt-2 grid grid-cols-2 gap-2 border-t border-hairline pt-1.5 text-label">
        <div>
          <span className="block font-mono text-micro uppercase tracking-wider text-ink-muted">
            Debit
          </span>
          <span
            className={cn(
              "font-mono font-medium tabular-nums",
              isDebit ? "text-positive" : "text-ink-muted",
            )}
          >
            {debitText}
          </span>
        </div>
        <div className="text-right">
          <span className="block font-mono text-micro uppercase tracking-wider text-ink-muted">
            Credit
          </span>
          <span
            className={cn(
              "font-mono font-medium tabular-nums",
              !isDebit ? "text-negative" : "text-ink-muted",
            )}
          >
            {creditText}
          </span>
        </div>
      </div>

      <div className="mt-2 flex items-center justify-between gap-2 border-t border-hairline pt-1.5">
        <Badge tone={reconcileMeta.tone} size="xs">
          {isReconciled && <Lock aria-hidden="true" className="h-2.5 w-2.5" />}
          {reconcileMeta.label}
        </Badge>

        {isReconciled ? (
          <Button type="button" variant="ghost" size="xs" disabled>
            <Lock aria-hidden="true" className="h-3 w-3" />
            <span>Locked</span>
          </Button>
        ) : entryStatus === "Draft" ? (
          <Button type="button" variant="ghost" size="xs" disabled>
            <span>Post draft first</span>
          </Button>
        ) : (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            loading={isToggling}
            disabled={isBusy}
            leftIcon={<Check className="h-3 w-3" />}
            onClick={() => onToggleReconcile(posting.id, posting.reconcileState)}
          >
            {posting.reconcileState === "Cleared" ? "Mark Uncleared" : "Mark Cleared"}
          </Button>
        )}
      </div>
    </div>
  );
}
