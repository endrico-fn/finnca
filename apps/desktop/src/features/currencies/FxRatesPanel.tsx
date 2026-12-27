import { Trash2 } from "lucide-react";
import {
  AlertBanner,
  Badge,
  Button,
  LoadingState,
  Panel,
  PanelBody,
  PanelHeader,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui";
import type { FxRateRecord, FxRateType } from "@/lib/bindings";
import { formatDisplayDate } from "@/lib/dates";
import { useUiStore } from "@/stores/uiStore";

const RATE_TYPE_BADGE_TONE: Record<FxRateType, "accent" | "info" | "warning" | "neutral"> = {
  Spot: "info",
  Closing: "accent",
  Average: "warning",
  Executed: "neutral",
};

export interface FxRatesPanelProps {
  fxRates: readonly FxRateRecord[];
  pendingDeleteRateId: string | null;
  isLoading: boolean;
  isError: boolean;
  error: unknown;
  onRetry: () => void;
  onDeleteRate: (rateId: string) => void;
}

export function FxRatesPanel({
  fxRates,
  pendingDeleteRateId,
  isLoading,
  isError,
  error,
  onRetry,
  onDeleteRate,
}: FxRatesPanelProps) {
  const dateFormat = useUiStore((state) => state.dateFormat);
  return (
    <Panel>
      <PanelHeader
        title="FX Rate Snapshot Ledger"
        description="Recorded manual quotes and transaction-executed FX rates (Draft entries excluded)."
      />
      <PanelBody compact>
        {isError ? (
          <AlertBanner tone="negative" onRetry={onRetry} className="px-3 py-2">
            {error instanceof Error ? error.message : "Failed to load FX rate snapshots."}
          </AlertBanner>
        ) : isLoading && fxRates.length === 0 ? (
          <LoadingState label="Loading FX rate snapshots..." />
        ) : (
          <div className="max-h-[340px] overflow-y-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-hairline font-mono text-caption uppercase tracking-wider text-ink-muted">
                  <th className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] font-medium">
                    Observed Date
                  </th>
                  <th className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] font-medium">
                    Pair
                  </th>
                  <th className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right font-medium">
                    Rate
                  </th>
                  <th className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] font-medium">
                    Type
                  </th>
                  <th className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] font-medium">
                    Source
                  </th>
                  <th className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right font-medium">
                    Action
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-hairline">
                {fxRates.map((rate) => (
                  <tr key={rate.id} className="hover:bg-hover/50">
                    <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] font-mono text-ink-secondary tabular-nums">
                      {formatDisplayDate(rate.observedAt, dateFormat)}
                    </td>
                    <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] font-mono font-medium text-ink">
                      {rate.fromCurrency} → {rate.toCurrency}
                    </td>
                    <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right font-mono text-ink tabular-nums">
                      {rate.rateDecimal}
                    </td>
                    <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)]">
                      <Badge tone={RATE_TYPE_BADGE_TONE[rate.rateType]} size="xs">
                        {rate.rateType}
                      </Badge>
                    </td>
                    <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] font-mono text-label text-ink-muted">
                      {rate.source}
                    </td>
                    <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right">
                      {rate.canDelete ? (
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          aria-label={`Delete FX rate ${rate.fromCurrency} to ${rate.toCurrency} on ${rate.observedAt}`}
                          loading={pendingDeleteRateId === rate.id}
                          onClick={() => onDeleteRate(rate.id)}
                          className="text-ink-muted hover:text-negative"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      ) : (
                        <Tooltip>
                          <TooltipTrigger
                            type="button"
                            className="inline-block cursor-help rounded-xs font-mono text-caption text-ink-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                          >
                            Locked
                          </TooltipTrigger>
                          <TooltipContent>
                            Transaction-linked rates cannot be deleted
                          </TooltipContent>
                        </Tooltip>
                      )}
                    </td>
                  </tr>
                ))}
                {fxRates.length === 0 && !isLoading && (
                  <tr>
                    <td colSpan={6} className="px-3 py-6 text-center text-xs text-ink-muted">
                      No FX rates recorded yet. Click "Record FX Rate" to add a snapshot.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </PanelBody>
    </Panel>
  );
}
