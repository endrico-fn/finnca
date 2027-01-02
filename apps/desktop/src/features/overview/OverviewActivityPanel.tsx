import { ArrowUpRight } from "lucide-react";
import {
  AccountPathDisplay,
  Badge,
  Button,
  Panel,
  SegmentedControl,
  Status,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui";
import type {
  CurrencyExposureItem_Serialize,
  LedgerEntryRow,
  PathBreakdownItem,
} from "@/lib/bindings";
import { cn } from "@/lib/cn";
import { formatDisplayDate, formatPercentageValue } from "@/lib/dates";
import { formatMinorMoney } from "@/lib/format";
import { type AppRoute, useUiStore } from "@/stores/uiStore";

export type OverviewActivityTab = "recent" | "expenses" | "fx";

export interface OverviewActivityPanelProps {
  activeTab: OverviewActivityTab;
  onTabChange: (tab: OverviewActivityTab) => void;
  recentEntries: readonly LedgerEntryRow[];
  recentLoading: boolean;
  expensesLoading?: boolean;
  topExpensePaths: readonly PathBreakdownItem[];
  fxExposureItems: readonly CurrencyExposureItem_Serialize[];
  fxExposureLoading: boolean;
  baseCurrency: string;
  baseSymbol: string;
  baseExponent: number;
  privacyMode: boolean;
  onOpenAccountLedger: (path: string) => void;
  onOpenEntry?: (entryId: string) => void;
  onNavigate: (route: AppRoute) => void;
}

export function OverviewActivityPanel({
  activeTab,
  onTabChange,
  recentEntries,
  recentLoading,
  expensesLoading = false,
  topExpensePaths,
  fxExposureItems,
  fxExposureLoading,
  baseCurrency,
  baseSymbol,
  baseExponent,
  privacyMode,
  onOpenAccountLedger,
  onOpenEntry,
  onNavigate,
}: OverviewActivityPanelProps) {
  const dateFormat = useUiStore((state) => state.dateFormat);
  const destinationRoute: AppRoute =
    activeTab === "recent" ? "ledger" : activeTab === "expenses" ? "reports" : "currencies";
  const destinationLabel =
    activeTab === "recent" ? "Ledger" : activeTab === "expenses" ? "Reports" : "Currencies";

  return (
    <Panel className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-hairline px-3 py-2">
        <SegmentedControl
          ariaLabel="Activity view"
          value={activeTab}
          onValueChange={onTabChange}
          options={[
            { value: "recent", label: "Recent Entries" },
            { value: "expenses", label: "Top Expenses" },
            { value: "fx", label: "FX Exposure" },
          ]}
        />

        <Button
          type="button"
          variant="ghost"
          size="xs"
          rightIcon={<ArrowUpRight className="h-3 w-3" />}
          onClick={() => onNavigate(destinationRoute)}
        >
          {destinationLabel}
        </Button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-1">
        {activeTab === "recent" &&
          (recentLoading ? (
            <div className="flex h-full items-center justify-center font-mono text-label text-ink-muted">
              Loading recent ledger activity...
            </div>
          ) : recentEntries.length > 0 ? (
            <div className="overflow-x-auto">
              <div className="min-w-[540px] divide-y divide-hairline">
                {recentEntries.map((entry) => {
                  const label = entry.payee || entry.description || "Journal entry";
                  const fromPath = entry.accountPaths[0] ?? "";
                  const toPath = entry.accountPaths[1] ?? "";
                  const extraCount = Math.max(0, entry.accountPaths.length - 2);
                  const statusTone =
                    entry.status === "Draft"
                      ? "warning"
                      : entry.status === "Reversed"
                        ? "neutral"
                        : entry.hasReconciledPostings
                          ? "accent"
                          : "positive";
                  const statusLabel =
                    entry.status === "Draft"
                      ? "Draft"
                      : entry.status === "Reversed"
                        ? "Reversed"
                        : entry.hasReconciledPostings
                          ? "Reconciled"
                          : entry.hasClearedPostings
                            ? "Cleared"
                            : "Posted";

                  return (
                    <button
                      key={entry.id}
                      type="button"
                      onClick={() => (onOpenEntry ? onOpenEntry(entry.id) : onNavigate("ledger"))}
                      className="grid w-full grid-cols-[98px_minmax(120px,1fr)_minmax(180px,1.5fr)_auto_86px] items-center gap-3 px-2 py-1.5 text-left transition-colors hover:bg-hover/60 cursor-pointer"
                    >
                      <span className="font-mono text-label text-ink-muted tabular-nums">
                        {formatDisplayDate(entry.entryDate, dateFormat)}
                      </span>

                      <Tooltip>
                        <TooltipTrigger asChild>
                          <span className="truncate text-xs font-medium text-ink">{label}</span>
                        </TooltipTrigger>
                        <TooltipContent className="max-w-[320px] break-words">
                          {label}
                        </TooltipContent>
                      </Tooltip>

                      <div className="flex min-w-0 items-center gap-1.5 text-label text-ink-muted">
                        {fromPath && <AccountPathDisplay path={fromPath} compact />}
                        {toPath && (
                          <>
                            <span aria-hidden="true" className="shrink-0 text-ink-subtle">
                              →
                            </span>
                            <AccountPathDisplay path={toPath} compact />
                          </>
                        )}
                        {extraCount > 0 && (
                          <Badge tone="neutral" mono size="xs">
                            +{extraCount}
                          </Badge>
                        )}
                      </div>

                      <span
                        className={cn(
                          "text-right font-mono text-xs font-medium tabular-nums",
                          privacyMode
                            ? "text-ink-muted"
                            : entry.primaryAmountMinor >= 0
                              ? "text-ink"
                              : "text-negative",
                        )}
                      >
                        {formatMinorMoney(
                          entry.primaryAmountMinor,
                          entry.primaryExponent,
                          entry.primarySymbol,
                          { privacyBlur: privacyMode },
                        )}
                      </span>

                      <div className="flex justify-end">
                        <Status tone={statusTone} label={statusLabel} />
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          ) : (
            <div className="flex h-full items-center justify-center px-4 text-center text-xs text-ink-muted">
              No journal entries recorded yet. Press N to capture your first transaction.
            </div>
          ))}

        {activeTab === "expenses" &&
          (expensesLoading && topExpensePaths.length === 0 ? (
            <div className="flex h-full items-center justify-center font-mono text-label text-ink-muted">
              Loading expense breakdown...
            </div>
          ) : topExpensePaths.length > 0 ? (
            <div className="grid grid-cols-1 gap-x-4 gap-y-1 p-1 md:grid-cols-2">
              {topExpensePaths.map((item) => {
                const rawShare = Number(item.sharePct);
                const widthPct = Number.isFinite(rawShare)
                  ? Math.max(2, Math.min(100, rawShare))
                  : 0;
                return (
                  <button
                    key={item.pathPrefix}
                    type="button"
                    onClick={() => onOpenAccountLedger(item.pathPrefix)}
                    className="block w-full rounded-xs border border-transparent px-2 py-1.5 text-left transition-colors hover:border-hairline hover:bg-hover/60 cursor-pointer"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <AccountPathDisplay
                        path={item.pathPrefix}
                        compact
                        className="min-w-0 flex-1"
                      />
                      <div className="flex shrink-0 items-center gap-2 font-mono text-xs tabular-nums">
                        <span className="text-label text-ink-muted">
                          {formatPercentageValue(item.sharePct, privacyMode)}
                        </span>
                        <span className="font-medium text-ink">
                          {formatMinorMoney(item.amountMinor, baseExponent, baseSymbol, {
                            privacyBlur: privacyMode,
                          })}
                        </span>
                      </div>
                    </div>
                    <div className="mt-1 h-1 w-full overflow-hidden rounded-xs bg-canvas">
                      <div
                        className="h-full origin-left rounded-none bg-accent transition-transform duration-slow ease-enter"
                        style={{ transform: `scaleX(${(privacyMode ? 40 : widthPct) / 100})` }}
                      />
                    </div>
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="flex h-full items-center justify-center px-4 text-center text-xs text-ink-muted">
              No posted expenses recorded for the current period.
            </div>
          ))}

        {activeTab === "fx" &&
          (fxExposureLoading ? (
            <div className="flex h-full items-center justify-center font-mono text-label text-ink-muted">
              Loading FX exposure...
            </div>
          ) : fxExposureItems.length > 0 ? (
            <div className="divide-y divide-hairline">
              {fxExposureItems.map((item) => {
                const isBase = item.currencyCode === baseCurrency;
                return (
                  <button
                    key={item.currencyCode}
                    type="button"
                    onClick={() => onNavigate("currencies")}
                    className="grid w-full grid-cols-[88px_1fr_1fr_1fr] items-center gap-3 px-2 py-1.5 text-left transition-colors hover:bg-hover/60 cursor-pointer"
                  >
                    <div className="flex items-center gap-1.5">
                      <Badge tone={isBase ? "accent" : "neutral"} mono size="xs">
                        {item.currencyCode}
                      </Badge>
                    </div>

                    <div className="font-mono text-xs text-ink tabular-nums">
                      {formatMinorMoney(item.netNativeMinor, item.exponent, item.symbol, {
                        privacyBlur: privacyMode,
                      })}
                    </div>

                    <div className="font-mono text-label text-ink-muted tabular-nums">
                      {isBase
                        ? "Base currency"
                        : item.latestRateDecimal
                          ? `1 ${item.currencyCode} = ${item.latestRateDecimal} ${baseCurrency}`
                          : "Missing FX rate"}
                    </div>

                    <div className="text-right font-mono text-xs font-medium text-ink tabular-nums">
                      {item.baseEquivalentMinor !== null
                        ? formatMinorMoney(item.baseEquivalentMinor, baseExponent, baseSymbol, {
                            privacyBlur: privacyMode,
                          })
                        : "—"}
                    </div>
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="flex h-full items-center justify-center px-4 text-center text-xs text-ink-muted">
              No foreign currency positions active in this vault.
            </div>
          ))}
      </div>
    </Panel>
  );
}
