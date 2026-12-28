import { useMutation } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, Edit3, Plus, Target, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import {
  AccountPathDisplay,
  AlertBanner,
  Badge,
  type BadgeTone,
  Button,
  ConfirmDialog,
  KpiCard,
  LoadingState,
  Panel,
  PanelBody,
  PanelHeader,
} from "@/components/ui";
import { expectOk } from "@/lib/api";
import { type BudgetProgressItem, type BudgetStatus, commands } from "@/lib/bindings";
import { cn } from "@/lib/cn";
import { formatDisplayDate, formatPercentageValue, getTodayIsoDate } from "@/lib/dates";
import { formatMinorMoney } from "@/lib/format";
import { queryClient } from "@/lib/queryClient";
import { useUiStore } from "@/stores/uiStore";
import { shiftBudgetPeriodDate } from "./planningCalendar";
import { PLANNING_QUERY_KEY } from "./queryKeys";

const BUDGET_STATUS_META: Record<
  BudgetStatus,
  { label: string; badgeTone: BadgeTone; barClass: string }
> = {
  OnTrack: { label: "On Track", badgeTone: "positive", barClass: "bg-accent" },
  NearLimit: { label: "Near Limit", badgeTone: "warning", barClass: "bg-warning" },
  Exceeded: { label: "Exceeded", badgeTone: "negative", barClass: "bg-negative" },
};

export interface BudgetsTabPanelProps {
  budgets: readonly BudgetProgressItem[];
  asOfDate: string | null;
  onAsOfDateChange: (nextDate: string | null) => void;
  privacyMode: boolean;
  isLoading: boolean;
  isError: boolean;
  error: unknown;
  onRetry: () => void;
  onCreateBudget: () => void;
  onEditBudget: (budget: BudgetProgressItem) => void;
}

export function BudgetsTabPanel({
  budgets,
  asOfDate,
  onAsOfDateChange,
  privacyMode,
  isLoading,
  isError,
  error,
  onRetry,
  onCreateBudget,
  onEditBudget,
}: BudgetsTabPanelProps) {
  const pushToast = useUiStore((state) => state.pushToast);
  const dateFormat = useUiStore((state) => state.dateFormat);
  const [pendingDeleteBudgetId, setPendingDeleteBudgetId] = useState<string | null>(null);
  const [confirmDeleteBudget, setConfirmDeleteBudget] = useState<BudgetProgressItem | null>(null);

  const deleteBudgetMutation = useMutation({
    mutationFn: async (budgetId: string) => {
      expectOk(await commands.deleteBudget(budgetId));
    },
    onMutate: (budgetId) => setPendingDeleteBudgetId(budgetId),
    onSettled: () => setPendingDeleteBudgetId(null),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: PLANNING_QUERY_KEY });
      setConfirmDeleteBudget(null);
      pushToast({
        tone: "positive",
        title: "Budget deleted",
        description: "The path budget rule was removed.",
      });
    },
    onError: (err) => {
      pushToast({
        tone: "negative",
        title: "Failed to delete budget",
        description: err instanceof Error ? err.message : "Delete failed.",
      });
    },
  });

  const budgetCounts = useMemo(() => {
    let active = 0;
    let onTrack = 0;
    let nearLimit = 0;
    let exceeded = 0;
    for (const budget of budgets) {
      if (!budget.isActive) {
        continue;
      }
      active += 1;
      if (budget.status === "OnTrack") {
        onTrack += 1;
      } else if (budget.status === "NearLimit") {
        nearLimit += 1;
      } else {
        exceeded += 1;
      }
    }
    return { active, onTrack, nearLimit, exceeded };
  }, [budgets]);

  const todayIso = getTodayIsoDate();
  const effectiveAsOf = asOfDate ?? todayIso;
  const navigationPeriod = budgets[0]?.periodType ?? "Monthly";

  return (
    <div className="space-y-[var(--space-section-gap)]">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xs border border-hairline bg-surface px-3 py-2">
        <div className="flex items-center gap-2 text-xs">
          <span className="font-mono text-caption uppercase tracking-wider text-ink-muted">
            Evaluation Date
          </span>
          <span className="font-mono font-medium text-ink tabular-nums">
            {formatDisplayDate(effectiveAsOf, dateFormat)}
          </span>
          {asOfDate !== null && asOfDate !== todayIso && (
            <Badge tone="info" mono size="xs">
              Historical / Projected
            </Badge>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            leftIcon={<ChevronLeft className="h-3.5 w-3.5" />}
            onClick={() =>
              onAsOfDateChange(shiftBudgetPeriodDate(effectiveAsOf, navigationPeriod, -1))
            }
          >
            Prev
          </Button>
          <Button
            type="button"
            variant={asOfDate === null ? "secondary" : "primary"}
            size="xs"
            onClick={() => onAsOfDateChange(null)}
            disabled={asOfDate === null}
          >
            Current
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            rightIcon={<ChevronRight className="h-3.5 w-3.5" />}
            onClick={() =>
              onAsOfDateChange(shiftBudgetPeriodDate(effectiveAsOf, navigationPeriod, 1))
            }
          >
            Next
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-[var(--space-section-gap)] sm:grid-cols-4">
        <KpiCard label="Active Budgets" value={budgetCounts.active} />
        <KpiCard label="On Track" value={budgetCounts.onTrack} valueClassName="text-accent" />
        <KpiCard label="Near Limit" value={budgetCounts.nearLimit} valueClassName="text-warning" />
        <KpiCard label="Exceeded" value={budgetCounts.exceeded} valueClassName="text-negative" />
      </div>

      {isError && (
        <AlertBanner tone="negative" onRetry={onRetry} className="px-4 py-3">
          {error instanceof Error ? error.message : "Failed to load budgets."}
        </AlertBanner>
      )}

      {isLoading ? (
        <LoadingState framed label="Evaluating path budgets..." />
      ) : budgets.length === 0 ? (
        <Panel>
          <PanelBody className="flex flex-col items-center justify-center py-12 text-center">
            <Target aria-hidden="true" className="mb-2.5 h-5 w-5 text-accent" strokeWidth={1.5} />
            <p className="text-xs font-medium text-ink">No path budgets configured</p>
            <p className="mt-1 max-w-md text-label leading-relaxed text-ink-muted">
              Attach spending targets to any colon-delimited expense prefix such as{" "}
              <span className="font-mono text-ink-secondary">Expenses:Living</span> or{" "}
              <span className="font-mono text-ink-secondary">Expenses:Operations:Cloud</span>.
            </p>
            <Button
              type="button"
              variant="primary"
              size="sm"
              className="mt-4"
              leftIcon={<Plus className="h-3.5 w-3.5" />}
              onClick={onCreateBudget}
            >
              Create First Budget
            </Button>
          </PanelBody>
        </Panel>
      ) : (
        <div className="grid grid-cols-1 gap-[var(--space-section-gap)] lg:grid-cols-2">
          {budgets.map((budget) => {
            const statusMeta = BUDGET_STATUS_META[budget.status];
            const rawPct = Number(budget.usedPct);
            const widthPct = Number.isFinite(rawPct) ? Math.max(0, Math.min(100, rawPct)) : 0;
            const isTargetSurplusType =
              budget.accountPathPrefix.startsWith("Income") ||
              budget.accountPathPrefix.startsWith("Asset");

            return (
              <Panel key={budget.id} className={cn(!budget.isActive && "opacity-70")}>
                <PanelHeader
                  title={
                    <div className="flex flex-wrap items-center gap-2">
                      <AccountPathDisplay path={budget.accountPathPrefix} showRootBadge />
                      <Badge tone="neutral" mono size="xs">
                        {budget.currencyCode}
                      </Badge>
                      <Badge tone="neutral" size="xs">
                        {budget.periodType}
                      </Badge>
                      {budget.rollover && (
                        <Badge tone="info" mono size="xs">
                          {budget.rolloverCarryMinor > 0
                            ? `Rollover ${formatMinorMoney(
                                budget.rolloverCarryMinor,
                                budget.exponent,
                                budget.symbol,
                                { showSign: true, privacyBlur: privacyMode },
                              )}`
                            : "Rollover"}
                        </Badge>
                      )}
                      {budget.startDate && (
                        <Badge tone="neutral" mono size="xs">
                          Since {formatDisplayDate(budget.startDate, dateFormat)}
                        </Badge>
                      )}
                      {budget.missingFxCurrencies.length > 0 && (
                        <Badge tone="warning" mono size="xs">
                          Missing FX: {budget.missingFxCurrencies.join(", ")}
                        </Badge>
                      )}
                      {!budget.isActive && (
                        <Badge tone="neutral" size="xs">
                          Paused
                        </Badge>
                      )}
                    </div>
                  }
                  actions={
                    <div className="flex items-center gap-1">
                      <Badge tone={statusMeta.badgeTone} size="xs">
                        {statusMeta.label}
                      </Badge>
                      <Button
                        type="button"
                        variant="icon"
                        size="xs"
                        aria-label={`Edit budget ${budget.accountPathPrefix}`}
                        onClick={() => onEditBudget(budget)}
                      >
                        <Edit3 className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        type="button"
                        variant="icon"
                        size="xs"
                        aria-label={`Delete budget ${budget.accountPathPrefix}`}
                        loading={pendingDeleteBudgetId === budget.id}
                        onClick={() => setConfirmDeleteBudget(budget)}
                        className="hover:text-negative"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  }
                />
                <PanelBody className="space-y-3">
                  <div>
                    <div className="mb-1.5 flex items-center justify-between gap-2 font-mono text-xs tabular-nums">
                      <span className="text-ink">
                        {formatMinorMoney(budget.spentMinor, budget.exponent, budget.symbol, {
                          privacyBlur: privacyMode,
                        })}{" "}
                        <span className="text-ink-muted">
                          /{" "}
                          {formatMinorMoney(
                            budget.effectiveLimitMinor,
                            budget.exponent,
                            budget.symbol,
                            { privacyBlur: privacyMode },
                          )}
                        </span>
                      </span>
                      <span className="font-medium text-ink-secondary">
                        {formatPercentageValue(budget.usedPct, privacyMode)}
                      </span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-xs bg-canvas">
                      <div
                        className={cn(
                          "h-full origin-left rounded-none transition-transform duration-slow ease-enter",
                          statusMeta.barClass,
                        )}
                        style={{ transform: `scaleX(${(privacyMode ? 40 : widthPct) / 100})` }}
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-3 gap-2 border-t border-hairline pt-2.5">
                    <div>
                      <div className="font-mono text-caption uppercase tracking-wider text-ink-muted">
                        {isTargetSurplusType ? "Target Gap" : "Remaining"}
                      </div>
                      <div
                        className={cn(
                          "mt-0.5 font-mono text-xs font-medium tabular-nums",
                          privacyMode
                            ? "text-ink"
                            : budget.remainingMinor < 0
                              ? "text-negative"
                              : "text-positive",
                        )}
                      >
                        {formatMinorMoney(budget.remainingMinor, budget.exponent, budget.symbol, {
                          privacyBlur: privacyMode,
                        })}
                      </div>
                    </div>

                    <div>
                      <div className="font-mono text-caption uppercase tracking-wider text-ink-muted">
                        {isTargetSurplusType ? "Daily Target Pace" : "Daily Safe Spend"}
                      </div>
                      <div className="mt-0.5 font-mono text-xs font-medium text-ink tabular-nums">
                        {formatMinorMoney(
                          budget.dailySafeSpendMinor,
                          budget.exponent,
                          budget.symbol,
                          { privacyBlur: privacyMode },
                        )}
                      </div>
                    </div>

                    <div className="text-right">
                      <div className="font-mono text-caption uppercase tracking-wider text-ink-muted">
                        Window
                      </div>
                      <div className="mt-0.5 font-mono text-label text-ink-secondary tabular-nums">
                        {formatDisplayDate(budget.periodStart, dateFormat)} →{" "}
                        {formatDisplayDate(budget.periodEnd, dateFormat)}
                      </div>
                    </div>
                  </div>
                </PanelBody>
              </Panel>
            );
          })}
        </div>
      )}

      <ConfirmDialog
        open={Boolean(confirmDeleteBudget)}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            setConfirmDeleteBudget(null);
          }
        }}
        title="Delete Budget"
        description={
          confirmDeleteBudget
            ? `Remove prefix budget tracking for ${confirmDeleteBudget.accountPathPrefix}? Recorded ledger transactions remain untouched.`
            : ""
        }
        loading={deleteBudgetMutation.isPending}
        onConfirm={() => {
          if (confirmDeleteBudget) {
            deleteBudgetMutation.mutate(confirmDeleteBudget.id);
          }
        }}
      />
    </div>
  );
}
