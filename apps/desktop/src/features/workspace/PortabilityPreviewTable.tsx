import { AccountPathDisplay, AlertBanner, Badge } from "@/components/ui";
import type { CurrencyDef, ImportPreviewResult_Serialize } from "@/lib/bindings";
import { cn } from "@/lib/cn";
import { formatMinorMoney } from "@/lib/format";

export interface PortabilityPreviewTableProps {
  previewResult: ImportPreviewResult_Serialize;
  currencyByCode: ReadonlyMap<string, CurrencyDef>;
  privacyMode: boolean;
}

export function PortabilityPreviewTable({
  previewResult,
  currencyByCode,
  privacyMode,
}: PortabilityPreviewTableProps) {
  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone="neutral" mono size="xs">
            {previewResult.format}
          </Badge>
          <Badge tone="accent" mono size="xs">
            {previewResult.totalRows} candidate row(s)
          </Badge>
          {previewResult.duplicateCount > 0 && (
            <Badge tone="warning" mono size="xs">
              {previewResult.duplicateCount} duplicate(s)
            </Badge>
          )}
        </div>
      </div>

      {previewResult.warnings.length > 0 && (
        <AlertBanner tone="warning" className="px-3 py-2 text-label">
          {previewResult.warnings.join(" · ")}
        </AlertBanner>
      )}

      <div className="max-h-72 overflow-auto rounded-xs border border-hairline bg-canvas">
        <table className="w-full min-w-[760px] border-collapse text-left text-xs">
          <thead className="sticky top-0 bg-elevated">
            <tr className="border-b border-hairline font-mono text-caption uppercase tracking-wider text-ink-muted">
              <th className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] font-medium">
                Date
              </th>
              <th className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] font-medium">
                Payee / Description
              </th>
              <th className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right font-medium">
                Amount
              </th>
              <th className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] font-medium">
                Suggested Account
              </th>
              <th className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] font-medium">
                Rule Match
              </th>
              <th className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right font-medium">
                Duplicate
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-hairline">
            {previewResult.rows.map((row) => {
              const ccy = currencyByCode.get(row.currencyCode);
              return (
                <tr key={row.rowIndex} className="hover:bg-hover/40">
                  <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] font-mono text-ink-secondary tabular-nums">
                    {row.entryDate}
                  </td>
                  <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)]">
                    <div className="font-medium text-ink">
                      {row.payee.trim() || row.description.trim() || "—"}
                    </div>
                    {row.payee.trim() && row.description.trim() && (
                      <div className="truncate text-label text-ink-muted">{row.description}</div>
                    )}
                  </td>
                  <td
                    className={cn(
                      "px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right font-mono font-medium tabular-nums",
                      privacyMode
                        ? "text-ink"
                        : row.amountMinor < 0
                          ? "text-negative"
                          : "text-positive",
                    )}
                  >
                    {formatMinorMoney(
                      row.amountMinor,
                      ccy?.exponent ?? 2,
                      ccy?.symbol ?? row.currencyCode,
                      { showSign: true, privacyBlur: privacyMode },
                    )}
                  </td>
                  <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)]">
                    {row.suggestedAccountPath ? (
                      <AccountPathDisplay path={row.suggestedAccountPath} compact />
                    ) : (
                      <span className="font-mono text-label text-ink-muted">Fallback</span>
                    )}
                  </td>
                  <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)]">
                    <div className="flex flex-wrap items-center gap-1">
                      {row.matchedRuleName ? (
                        <Badge tone="accent" size="xs">
                          {row.matchedRuleName}
                        </Badge>
                      ) : (
                        <span className="text-label text-ink-muted">—</span>
                      )}
                      {row.suggestedTags.map((tag) => (
                        <Badge key={tag} tone="info" mono size="xs">
                          #{tag}
                        </Badge>
                      ))}
                    </div>
                  </td>
                  <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right">
                    <Badge tone={row.isDuplicate ? "warning" : "positive"} size="xs">
                      {row.isDuplicate ? "Duplicate" : "New"}
                    </Badge>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
