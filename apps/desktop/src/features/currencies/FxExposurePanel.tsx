import { AlertBanner, Badge, LoadingState, Panel, PanelBody, PanelHeader } from "@/components/ui";
import type { FxExposureReport_Serialize } from "@/lib/bindings";
import { cn } from "@/lib/cn";
import { formatMinorMoney } from "@/lib/format";

export interface FxExposurePanelProps {
  exposure: FxExposureReport_Serialize | undefined;
  effectiveBaseCurrency: string;
  privacyMode: boolean;
  isLoading: boolean;
  isError: boolean;
  error: unknown;
  onRetry: () => void;
  onOpenRecordModalForPair: (from?: string, to?: string) => void;
}

export function FxExposurePanel({
  exposure,
  effectiveBaseCurrency,
  privacyMode,
  isLoading,
  isError,
  error,
  onRetry,
  onOpenRecordModalForPair,
}: FxExposurePanelProps) {
  return (
    <Panel>
      <PanelHeader
        title="Multi-Currency FX Exposure Summary"
        description="Net assets, liabilities, and Selinger Trading:FX clearing positions across active ledger currencies."
      />
      <PanelBody compact>
        {isError ? (
          <AlertBanner tone="negative" onRetry={onRetry} className="px-3 py-2">
            {error instanceof Error ? error.message : "Failed to load FX exposure summary."}
          </AlertBanner>
        ) : isLoading && (exposure?.items ?? []).length === 0 ? (
          <LoadingState label="Loading FX exposure summary..." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-hairline font-mono text-caption uppercase tracking-wider text-ink-muted">
                  <th className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] font-medium">
                    Currency
                  </th>
                  <th className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right font-medium">
                    Assets
                  </th>
                  <th className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right font-medium">
                    Liabilities
                  </th>
                  <th className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right font-medium">
                    Net Native
                  </th>
                  <th className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right font-medium">
                    Trading:FX Position
                  </th>
                  <th className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right font-medium">
                    Latest Rate
                  </th>
                  <th className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right font-medium">
                    Base Equivalent
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-hairline">
                {(exposure?.items ?? []).map((item) => {
                  const isBase = item.currencyCode === effectiveBaseCurrency;
                  return (
                    <tr
                      key={item.currencyCode}
                      className="transition-colors duration-micro hover:bg-hover/50"
                    >
                      <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)]">
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono font-medium text-ink">
                            {item.currencyCode}
                          </span>
                          {isBase && (
                            <Badge tone="accent" mono size="xs">
                              BASE
                            </Badge>
                          )}
                        </div>
                      </td>
                      <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right font-mono text-ink-secondary tabular-nums">
                        {formatMinorMoney(item.assetsMinor, item.exponent, item.symbol, {
                          privacyBlur: privacyMode,
                        })}
                      </td>
                      <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right font-mono text-ink-secondary tabular-nums">
                        {formatMinorMoney(item.liabilitiesMinor, item.exponent, item.symbol, {
                          privacyBlur: privacyMode,
                        })}
                      </td>
                      <td
                        className={cn(
                          "px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right font-mono font-medium tabular-nums",
                          privacyMode
                            ? "text-ink-muted"
                            : item.netNativeMinor >= 0
                              ? "text-positive"
                              : "text-negative",
                        )}
                      >
                        {formatMinorMoney(item.netNativeMinor, item.exponent, item.symbol, {
                          showSign: true,
                          privacyBlur: privacyMode,
                        })}
                      </td>
                      <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right font-mono text-ink-muted tabular-nums">
                        {formatMinorMoney(item.tradingPositionMinor, item.exponent, item.symbol, {
                          showSign: true,
                          privacyBlur: privacyMode,
                        })}
                      </td>
                      <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right font-mono tabular-nums">
                        {isBase ? (
                          <span className="text-ink-muted">1.0 (BASE)</span>
                        ) : item.latestRateDecimal ? (
                          <span className="text-ink-secondary">
                            1 {item.currencyCode} = {item.latestRateDecimal} {effectiveBaseCurrency}
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() =>
                              onOpenRecordModalForPair(item.currencyCode, effectiveBaseCurrency)
                            }
                            className="inline-flex cursor-pointer items-center gap-1 rounded-xs border border-warning-border bg-warning-subtle px-1.5 py-0.5 text-caption font-medium text-warning hover:bg-hover"
                          >
                            Missing Rate · Set
                          </button>
                        )}
                      </td>
                      <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right font-mono font-medium text-ink tabular-nums">
                        {item.baseEquivalentMinor !== null && exposure
                          ? formatMinorMoney(
                              item.baseEquivalentMinor,
                              exposure.baseExponent,
                              exposure.baseSymbol,
                              { showSign: true, privacyBlur: privacyMode },
                            )
                          : "—"}
                      </td>
                    </tr>
                  );
                })}
                {(exposure?.items ?? []).length === 0 && !isLoading && (
                  <tr>
                    <td colSpan={7} className="px-3 py-6 text-center text-xs text-ink-muted">
                      No posted multi-currency positions recorded yet.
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
