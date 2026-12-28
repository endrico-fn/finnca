import { AlertBanner, Button } from "@/components/ui";
import type { ReconciliationRecord } from "@/lib/bindings";
import { formatMinorMoney } from "@/lib/format";

function formatReconciledTimestamp(isoTimestamp: string): string {
  if (isoTimestamp.length >= 16 && isoTimestamp.includes("T")) {
    return isoTimestamp.slice(0, 16).replace("T", " ");
  }
  return isoTimestamp;
}

export interface ReconcileHistoryTableProps {
  historyRecords: readonly ReconciliationRecord[];
  exponent: number;
  symbol: string;
  privacyMode: boolean;
  isError: boolean;
  error: unknown;
  canUnreconcile?: boolean;
  pendingUndoId?: string | null;
  onUndoReconciliation?: (record: ReconciliationRecord) => void;
}

export function ReconcileHistoryTable({
  historyRecords,
  exponent,
  symbol,
  privacyMode,
  isError,
  error,
  canUnreconcile = false,
  pendingUndoId = null,
  onUndoReconciliation,
}: ReconcileHistoryTableProps) {
  if (isError) {
    return (
      <AlertBanner tone="negative" className="px-3 py-2">
        {error instanceof Error ? error.message : "Failed to load reconciliation history."}
      </AlertBanner>
    );
  }

  if (historyRecords.length === 0) {
    return (
      <div className="rounded-xs border border-hairline bg-canvas px-4 py-8 text-center text-xs text-ink-muted">
        No completed statement reconciliations recorded for this account yet.
      </div>
    );
  }

  return (
    <div className="max-h-72 overflow-y-auto rounded-xs border border-hairline bg-canvas">
      <table className="w-full border-collapse text-left text-xs">
        <thead>
          <tr className="border-b border-hairline bg-elevated font-mono text-caption uppercase tracking-wider text-ink-muted">
            <th className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] font-medium">
              Statement Date
            </th>
            <th className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right font-medium">
              Ending Balance
            </th>
            <th className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right font-medium">
              Postings
            </th>
            <th className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right font-medium">
              Completed
            </th>
            {canUnreconcile && (
              <th className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right font-medium">
                Action
              </th>
            )}
          </tr>
        </thead>
        <tbody className="divide-y divide-hairline">
          {historyRecords.map((record, index) => {
            const isLatest = index === 0;
            return (
              <tr key={record.id}>
                <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] font-mono text-ink tabular-nums">
                  {record.statementDate}
                </td>
                <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right font-mono font-medium text-ink tabular-nums">
                  {formatMinorMoney(record.statementBalanceMinor, exponent, symbol, {
                    privacyBlur: privacyMode,
                  })}
                </td>
                <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right font-mono text-ink-secondary tabular-nums">
                  {record.postingCount}
                </td>
                <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right font-mono text-label text-ink-muted tabular-nums">
                  {formatReconciledTimestamp(record.reconciledAt)}
                </td>
                {canUnreconcile && (
                  <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right">
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      className="hover:text-negative"
                      loading={pendingUndoId === record.id}
                      disabled={
                        !isLatest || (pendingUndoId !== null && pendingUndoId !== record.id)
                      }
                      title={
                        isLatest
                          ? "Undo this reconciliation"
                          : "Reconciliations must be undone in reverse chronological order"
                      }
                      onClick={() => onUndoReconciliation?.(record)}
                    >
                      Unreconcile
                    </Button>
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
