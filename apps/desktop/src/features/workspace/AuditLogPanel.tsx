import { useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, ShieldCheck } from "lucide-react";
import { useState } from "react";
import {
  AlertBanner,
  Badge,
  Button,
  LoadingState,
  Panel,
  PanelBody,
  PanelHeader,
} from "@/components/ui";
import { commands } from "@/lib/bindings";
import { formatFinncaError } from "@/lib/format";
import { auditLogsQueryKey } from "@/lib/queryKeys";
import { useSessionStore } from "@/stores/sessionStore";

const PAGE_SIZE = 20;

function formatAuditTimestamp(iso: string): string {
  if (iso.length >= 19 && iso.includes("T")) {
    return iso.slice(0, 19).replace("T", " ");
  }
  return iso;
}

export function AuditLogPanel() {
  const session = useSessionStore((state) => state.session);
  const vaultId = session?.vaultId;
  const [offset, setOffset] = useState(0);

  const auditQuery = useQuery({
    queryKey: auditLogsQueryKey(vaultId, PAGE_SIZE, offset),
    enabled: Boolean(session),
    queryFn: async () => {
      const result = await commands.listAuditLogs(PAGE_SIZE, offset);
      if (result.status === "error") {
        throw new Error(formatFinncaError(result.error));
      }
      return result.data;
    },
  });

  const items = auditQuery.data?.items ?? [];
  const totalCount = auditQuery.data?.totalCount ?? 0;
  const canPrev = offset > 0;
  const canNext = offset + PAGE_SIZE < totalCount;

  return (
    <Panel>
      <PanelHeader
        title={
          <span className="inline-flex items-center gap-2">
            <ShieldCheck aria-hidden="true" className="h-4 w-4 text-accent" />
            <span>Immutable Vault Audit Log</span>
            <Badge tone="neutral" mono size="xs">
              {totalCount} events
            </Badge>
          </span>
        }
        description="Chronological record of postings, reversals, reconciliations, rekeys, and settings updates."
      />
      <PanelBody compact className="space-y-3">
        {auditQuery.isError ? (
          <AlertBanner
            tone="negative"
            onRetry={() => void auditQuery.refetch()}
            className="px-3 py-2"
          >
            {auditQuery.error instanceof Error
              ? auditQuery.error.message
              : "Failed to load audit log entries."}
          </AlertBanner>
        ) : auditQuery.isLoading && !auditQuery.data ? (
          <LoadingState label="Loading vault audit history..." />
        ) : items.length === 0 ? (
          <div className="rounded-xs border border-hairline bg-canvas px-4 py-8 text-center text-xs text-ink-muted">
            No audit events recorded yet.
          </div>
        ) : (
          <>
            <div className="max-h-80 overflow-auto rounded-xs border border-hairline bg-canvas">
              <table className="w-full border-collapse text-left text-xs">
                <thead className="sticky top-0 z-10 bg-elevated">
                  <tr className="border-b border-hairline font-mono text-[10px] uppercase tracking-wider text-ink-muted">
                    <th className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] font-medium">
                      UTC Timestamp
                    </th>
                    <th className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] font-medium">
                      Action
                    </th>
                    <th className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] font-medium">
                      Entity
                    </th>
                    <th className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] font-medium">
                      Summary
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-hairline">
                  {items.map((entry) => (
                    <tr key={entry.id} className="hover:bg-hover/40">
                      <td className="whitespace-nowrap px-[var(--space-cell-x)] py-[var(--space-cell-y)] font-mono text-[11px] text-ink-muted tabular-nums">
                        {formatAuditTimestamp(entry.createdAt)}
                      </td>
                      <td className="whitespace-nowrap px-[var(--space-cell-x)] py-[var(--space-cell-y)]">
                        <Badge tone="accent" mono size="xs">
                          {entry.action}
                        </Badge>
                      </td>
                      <td className="whitespace-nowrap px-[var(--space-cell-x)] py-[var(--space-cell-y)] font-mono text-[11px] text-ink-secondary">
                        {entry.entityType}
                      </td>
                      <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-ink">
                        {entry.summary}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {totalCount > PAGE_SIZE && (
              <div className="flex items-center justify-between gap-2 text-[11px] text-ink-muted">
                <span className="font-mono tabular-nums">
                  Showing {offset + 1}–{Math.min(offset + PAGE_SIZE, totalCount)} of {totalCount}
                </span>
                <div className="flex items-center gap-1.5">
                  <Button
                    type="button"
                    size="xs"
                    variant="secondary"
                    disabled={!canPrev}
                    leftIcon={<ChevronLeft className="h-3.5 w-3.5" />}
                    onClick={() => setOffset((prev) => Math.max(0, prev - PAGE_SIZE))}
                  >
                    Previous
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="secondary"
                    disabled={!canNext}
                    rightIcon={<ChevronRight className="h-3.5 w-3.5" />}
                    onClick={() => setOffset((prev) => prev + PAGE_SIZE)}
                  >
                    Next
                  </Button>
                </div>
              </div>
            )}
          </>
        )}
      </PanelBody>
    </Panel>
  );
}
