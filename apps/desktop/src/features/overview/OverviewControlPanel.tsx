import { ArrowUpRight, Play } from "lucide-react";
import { AccountPathDisplay, Badge, Button, Panel, SegmentedControl } from "@/components/ui";
import { formatScheduledDisplayAmount } from "@/features/planning";
import type {
  AccountLiquidityItem_Serialize,
  BudgetProgressItem,
  CurrencyDef,
  ScheduledEntryItem,
} from "@/lib/bindings";
import { cn } from "@/lib/cn";
import { formatDisplayDate, formatPercentageValue } from "@/lib/dates";
import { formatMinorMoney } from "@/lib/format";
import { type AppRoute, useUiStore } from "@/stores/uiStore";

export type OverviewControlTab = "accounts" | "budgets" | "scheduled";

export interface OverviewControlPanelProps {
  activeTab: OverviewControlTab;
  onTabChange: (tab: OverviewControlTab) => void;
  liquidityAccounts: readonly AccountLiquidityItem_Serialize[];
  accountsLoading?: boolean;
  budgets: readonly BudgetProgressItem[];
  budgetsLoading: boolean;
  scheduledEntries: readonly ScheduledEntryItem[];
  scheduledLoading?: boolean;
  scheduledError: string | null;
  onRetryScheduled: () => void;
  dueCount: number;
  pendingPostScheduledId: string | null;
  onPostScheduled: (scheduledId: string) => void;
  currencyByCode: ReadonlyMap<string, CurrencyDef>;
  baseCurrency: string;
  baseSymbol: string;
  baseExponent: number;
  privacyMode: boolean;
  onOpenAccountLedger: (path: string) => void;
  onNavigate: (route: AppRoute) => void;
}

export function OverviewControlPanel({
  activeTab,
  onTabChange,
  liquidityAccounts,
  accountsLoading = false,
  budgets,
  budgetsLoading,
  scheduledEntries,
  scheduledLoading = false,
  scheduledError,
  onRetryScheduled,
  dueCount,
  pendingPostScheduledId,
  onPostScheduled,
  currencyByCode,
  baseCurrency,
  baseSymbol,
  baseExponent,
  privacyMode,
  onOpenAccountLedger,
  onNavigate,
}: OverviewControlPanelProps) {
  const dateFormat = useUiStore((state) => state.dateFormat);
  const destinationRoute: AppRoute = activeTab === "accounts" ? "accounts" : "planning";
  const destinationLabel = activeTab === "accounts" ? "Accounts" : "Planning";

  return (
    <Panel className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-hairline px-3 py-2">
        <SegmentedControl
          ariaLabel="Operations view"
          value={activeTab}
          onValueChange={onTabChange}
          options={[
            { value: "accounts", label: "Accounts" },
            { value: "budgets", label: "Budgets" },
            {
              value: "scheduled",
              label: (
                <>
                  <span>Scheduled</span>
                  {dueCount > 0 && (
                    <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-xs bg-warning-subtle px-1 font-mono text-micro text-warning tabular-nums">
                      {dueCount}
                    </span>
                  )}
                </>
              ),
            },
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

      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-1.5">
        {activeTab === "accounts" &&
          (accountsLoading && liquidityAccounts.length === 0 ? (
            <div className="flex h-full items-center justify-center font-mono text-label text-ink-muted">
              Loading account liquidity...
            </div>
          ) : liquidityAccounts.length > 0 ? (
            <div className="divide-y divide-hairline">
              {liquidityAccounts.map((acct) => {
                const isForeign = acct.nativeCurrency !== baseCurrency;
                return (
                  <button
                    key={acct.accountId}
                    type="button"
                    onClick={() => onOpenAccountLedger(acct.path)}
                    className="flex w-full items-center justify-between gap-3 px-2 py-1.5 text-left transition-colors hover:bg-hover/60 cursor-pointer"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <AccountPathDisplay path={acct.path} compact className="min-w-0" />
                        <Badge tone={acct.accountType === "Asset" ? "accent" : "warning"} size="xs">
                          {acct.accountType === "Asset" ? "Asset" : "Liability"}
                        </Badge>
                      </div>
                    </div>

                    <div className="shrink-0 text-right font-mono tabular-nums">
                      <div
                        className={cn(
                          "text-xs font-medium",
                          privacyMode
                            ? "text-ink-muted"
                            : acct.nativeMinor >= 0
                              ? "text-ink"
                              : "text-negative",
                        )}
                      >
                        {formatMinorMoney(
                          acct.nativeMinor,
                          acct.nativeExponent,
                          acct.nativeSymbol,
                          { privacyBlur: privacyMode },
                        )}
                      </div>
                      {isForeign && (
                        <div className="text-caption text-ink-muted">
                          {acct.baseEquivalentMinor !== null
                            ? `≈ ${formatMinorMoney(
                                acct.baseEquivalentMinor,
                                baseExponent,
                                baseSymbol,
                                { privacyBlur: privacyMode },
                              )}`
                            : "Missing FX rate"}
                        </div>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="flex h-full items-center justify-center px-4 text-center text-xs text-ink-muted">
              No active Asset or Liability accounts found in this vault.
            </div>
          ))}

        {activeTab === "budgets" &&
          (budgetsLoading ? (
            <div className="flex h-full items-center justify-center font-mono text-label text-ink-muted">
              Loading budget telemetry...
            </div>
          ) : budgets.length > 0 ? (
            <div className="space-y-1.5 p-1">
              {budgets.map((budget) => {
                const rawPct = Number(budget.usedPct);
                const widthPct = Number.isFinite(rawPct) ? Math.max(2, Math.min(100, rawPct)) : 0;
                const barColor =
                  budget.status === "Exceeded"
                    ? "bg-negative"
                    : budget.status === "NearLimit"
                      ? "bg-warning"
                      : "bg-accent";
                return (
                  <button
                    key={budget.id}
                    type="button"
                    onClick={() => onOpenAccountLedger(budget.accountPathPrefix)}
                    className="block w-full rounded-xs border border-transparent px-2 py-1.5 text-left transition-colors hover:border-hairline hover:bg-hover/60 cursor-pointer"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <AccountPathDisplay
                        path={budget.accountPathPrefix}
                        compact
                        className="min-w-0 flex-1"
                      />
                      <span className="shrink-0 font-mono text-label text-ink-secondary tabular-nums">
                        {formatMinorMoney(budget.spentMinor, budget.exponent, budget.symbol, {
                          privacyBlur: privacyMode,
                        })}{" "}
                        /{" "}
                        {formatMinorMoney(
                          budget.effectiveLimitMinor,
                          budget.exponent,
                          budget.symbol,
                          { privacyBlur: privacyMode },
                        )}
                      </span>
                    </div>
                    <div className="mt-1 flex items-center gap-2">
                      <div className="h-1 flex-1 overflow-hidden rounded-xs bg-canvas">
                        <div
                          className={cn(
                            "h-full origin-left rounded-none transition-transform duration-slow ease-enter",
                            barColor,
                          )}
                          style={{ transform: `scaleX(${(privacyMode ? 40 : widthPct) / 100})` }}
                        />
                      </div>
                      <span className="w-10 shrink-0 text-right font-mono text-caption text-ink-muted tabular-nums">
                        {formatPercentageValue(budget.usedPct, privacyMode)}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="flex h-full items-center justify-center px-4 text-center text-xs text-ink-muted">
              No active budgets configured. Create one in Planning.
            </div>
          ))}

        {activeTab === "scheduled" &&
          (scheduledError ? (
            <div className="m-1 flex items-center justify-between gap-3 rounded-xs border border-negative-border bg-negative-subtle px-3 py-2 text-xs text-negative">
              <span className="truncate">{scheduledError}</span>
              <Button size="xs" variant="secondary" onClick={onRetryScheduled}>
                Retry
              </Button>
            </div>
          ) : scheduledLoading && scheduledEntries.length === 0 ? (
            <div className="flex h-full items-center justify-center font-mono text-label text-ink-muted">
              Loading scheduled entries...
            </div>
          ) : scheduledEntries.length > 0 ? (
            <div className="divide-y divide-hairline">
              {scheduledEntries.map((item) => {
                const dueTone = item.isOverdue ? "negative" : item.isDueToday ? "warning" : "info";
                const dueLabel = item.isOverdue
                  ? `Overdue ${Math.abs(item.daysUntilDue)}d`
                  : item.isDueToday
                    ? "Due Today"
                    : `In ${item.daysUntilDue}d`;

                return (
                  <div
                    key={item.id}
                    className="flex items-center justify-between gap-2 px-2 py-1.5"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-xs font-medium text-ink">{item.title}</span>
                        <Badge tone={dueTone} mono size="xs">
                          {dueLabel}
                        </Badge>
                      </div>
                      <div className="mt-0.5 flex items-center gap-1 truncate font-mono text-caption text-ink-muted tabular-nums">
                        <span>{formatDisplayDate(item.nextDueDate, dateFormat)}</span>
                        <span>·</span>
                        <span className="truncate">{item.toAccountPath}</span>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      <span className="font-mono text-xs font-medium text-ink tabular-nums">
                        {formatScheduledDisplayAmount(
                          item,
                          currencyByCode,
                          baseCurrency,
                          privacyMode,
                        )}
                      </span>
                      <Button
                        type="button"
                        variant={item.isOverdue || item.isDueToday ? "primary" : "secondary"}
                        size="xs"
                        leftIcon={<Play className="h-3 w-3" />}
                        loading={pendingPostScheduledId === item.id}
                        onClick={() => onPostScheduled(item.id)}
                      >
                        Post Now
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="flex h-full items-center justify-center px-4 text-center text-xs text-ink-muted">
              No active scheduled entries due or upcoming.
            </div>
          ))}
      </div>
    </Panel>
  );
}
