import { useMutation, useQuery } from "@tanstack/react-query";
import {
  AlertTriangle,
  CalendarClock,
  Edit3,
  Play,
  Plus,
  SkipForward,
  Target,
  Trash2,
} from "lucide-react";
import { useMemo, useState } from "react";
import { PageBody, PageFrame, PageHeader, PageToolbar } from "@/components/shell";
import {
  AccountPathDisplay,
  Badge,
  type BadgeTone,
  Button,
  Panel,
  PanelBody,
  PanelHeader,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@/components/ui";
import { ACCOUNTS_QUERY_KEY, accountListQueryKey } from "@/features/accounts/queryKeys";
import { LEDGER_QUERY_KEY, tagsQueryKey } from "@/features/ledger/queryKeys";
import {
  formatMinorBigIntMoney,
  parsePositiveDecimalToMinorBigInt,
} from "@/features/ledger/splitMath";
import {
  type BudgetProgressItem,
  type BudgetStatus,
  type CurrencyDef,
  commands,
  type ScheduledEntryItem,
} from "@/lib/bindings";
import { cn } from "@/lib/cn";
import { currenciesCatalogQueryKey, fetchCurrenciesFromIpc } from "@/lib/currencies";
import { formatPercentageValue } from "@/lib/dates";
import { formatFinncaError, formatMinorMoney } from "@/lib/format";
import { queryClient } from "@/lib/queryClient";
import { useSessionStore } from "@/stores/sessionStore";
import { useUiStore } from "@/stores/uiStore";
import { BudgetModal } from "./BudgetModal";
import { budgetsQueryKey, PLANNING_QUERY_KEY, scheduledQueryKey } from "./queryKeys";
import { ScheduledModal } from "./ScheduledModal";

export interface PlanningPageProps {
  baseCurrency?: string;
}

type PlanningTab = "budgets" | "scheduled";

const BUDGET_STATUS_META: Record<
  BudgetStatus,
  { label: string; badgeTone: BadgeTone; barClass: string }
> = {
  OnTrack: { label: "On Track", badgeTone: "positive", barClass: "bg-accent" },
  NearLimit: { label: "Near Limit", badgeTone: "warning", barClass: "bg-warning" },
  Exceeded: { label: "Exceeded", badgeTone: "negative", barClass: "bg-negative" },
};

/**
 * Formats a scheduled entry template amount with privacy masking and exact BigInt
 * formatting when the amount expression is a plain decimal.
 */
export function formatScheduledDisplayAmount(
  item: ScheduledEntryItem,
  currencyByCode: ReadonlyMap<string, CurrencyDef>,
  baseCurrency: string,
  privacyMode: boolean,
): string {
  if (privacyMode) {
    return "••••••";
  }
  const currencyCode = item.template.currencyCode ?? baseCurrency;
  const currency = currencyByCode.get(currencyCode);
  if (currency) {
    const minor = parsePositiveDecimalToMinorBigInt(
      item.template.amountExpression,
      currency.exponent,
    );
    if (minor !== null) {
      return formatMinorBigIntMoney(minor, currency.exponent, currency.symbol);
    }
    return `${currency.symbol} ${item.template.amountExpression}`;
  }
  return `${currencyCode} ${item.template.amountExpression}`;
}

function getDueBadge(item: ScheduledEntryItem): { label: string; tone: BadgeTone } {
  if (!item.isActive) {
    return { label: "Paused", tone: "neutral" };
  }
  if (item.isOverdue) {
    const overdueDays = Math.abs(item.daysUntilDue);
    return { label: `Overdue ${overdueDays}d`, tone: "negative" };
  }
  if (item.isDueToday) {
    return { label: "Due Today", tone: "warning" };
  }
  return { label: `In ${item.daysUntilDue}d`, tone: "info" };
}

/**
 * Planning Workbench housing prefix-based multi-currency Budgets (with rollover
 * carry and daily safe spend telemetry) and Recurring Scheduled Entries.
 */
export function PlanningPage({ baseCurrency: propBaseCurrency }: PlanningPageProps) {
  const session = useSessionStore((state) => state.session);
  const privacyMode = useUiStore((state) => state.privacyMode);
  const pushToast = useUiStore((state) => state.pushToast);

  const vaultId = session?.vaultId;
  const resolvedBaseCurrency = propBaseCurrency ?? session?.baseCurrency ?? "USD";

  const [activeTab, setActiveTab] = useState<PlanningTab>("budgets");
  const [budgetModalOpen, setBudgetModalOpen] = useState(false);
  const [editingBudget, setEditingBudget] = useState<BudgetProgressItem | null>(null);
  const [scheduledModalOpen, setScheduledModalOpen] = useState(false);
  const [editingScheduled, setEditingScheduled] = useState<ScheduledEntryItem | null>(null);

  const [pendingDeleteBudgetId, setPendingDeleteBudgetId] = useState<string | null>(null);
  const [pendingDeleteScheduledId, setPendingDeleteScheduledId] = useState<string | null>(null);
  const [pendingPostScheduledId, setPendingPostScheduledId] = useState<string | null>(null);
  const [pendingSkipScheduledId, setPendingSkipScheduledId] = useState<string | null>(null);

  const budgetsQuery = useQuery({
    queryKey: budgetsQueryKey(vaultId, null),
    queryFn: async () => {
      const result = await commands.listBudgets(null);
      if (result.status === "error") {
        throw new Error(formatFinncaError(result.error));
      }
      return result.data;
    },
  });

  const scheduledQuery = useQuery({
    queryKey: scheduledQueryKey(vaultId, null),
    queryFn: async () => {
      const result = await commands.listScheduled(null);
      if (result.status === "error") {
        throw new Error(formatFinncaError(result.error));
      }
      return result.data;
    },
  });

  const accountsQuery = useQuery({
    queryKey: accountListQueryKey(vaultId, false, false),
    queryFn: async () => {
      const result = await commands.listAccounts({
        accountType: null,
        search: null,
        includeArchived: false,
        includeSystem: false,
      });
      if (result.status === "error") {
        throw new Error(formatFinncaError(result.error));
      }
      return result.data;
    },
  });

  const currenciesQuery = useQuery({
    queryKey: currenciesCatalogQueryKey(vaultId),
    queryFn: fetchCurrenciesFromIpc,
  });

  const tagsQuery = useQuery({
    queryKey: tagsQueryKey(vaultId),
    queryFn: async () => {
      const result = await commands.listTags();
      if (result.status === "error") {
        throw new Error(formatFinncaError(result.error));
      }
      return result.data;
    },
  });

  const deleteBudgetMutation = useMutation({
    mutationFn: async (budgetId: string) => {
      const result = await commands.deleteBudget(budgetId);
      if (result.status === "error") {
        throw new Error(formatFinncaError(result.error));
      }
    },
    onMutate: (budgetId) => setPendingDeleteBudgetId(budgetId),
    onSettled: () => setPendingDeleteBudgetId(null),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: PLANNING_QUERY_KEY });
      pushToast({
        tone: "positive",
        title: "Budget deleted",
        description: "The path budget rule was removed.",
      });
    },
    onError: (error) => {
      pushToast({
        tone: "negative",
        title: "Failed to delete budget",
        description: error instanceof Error ? error.message : "Delete failed.",
      });
    },
  });

  const postScheduledMutation = useMutation({
    mutationFn: async (scheduledId: string) => {
      const result = await commands.postScheduledNow(scheduledId, null);
      if (result.status === "error") {
        throw new Error(formatFinncaError(result.error));
      }
      return result.data;
    },
    onMutate: (scheduledId) => setPendingPostScheduledId(scheduledId),
    onSettled: () => setPendingPostScheduledId(null),
    onSuccess: async (entry) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: PLANNING_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: LEDGER_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: ACCOUNTS_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: ["reports"] }),
      ]);
      pushToast({
        tone: "positive",
        title: "Scheduled entry posted",
        description: entry.description || entry.payee || entry.entryDate,
      });
    },
    onError: (error) => {
      pushToast({
        tone: "negative",
        title: "Failed to post scheduled entry",
        description: error instanceof Error ? error.message : "Post failed.",
      });
    },
  });

  const skipScheduledMutation = useMutation({
    mutationFn: async (scheduledId: string) => {
      const result = await commands.skipScheduled(scheduledId);
      if (result.status === "error") {
        throw new Error(formatFinncaError(result.error));
      }
      return result.data;
    },
    onMutate: (scheduledId) => setPendingSkipScheduledId(scheduledId),
    onSettled: () => setPendingSkipScheduledId(null),
    onSuccess: async (updated) => {
      await queryClient.invalidateQueries({ queryKey: PLANNING_QUERY_KEY });
      pushToast({
        tone: "neutral",
        title: "Occurrence skipped",
        description: `${updated.title} advanced to ${updated.nextDueDate}.`,
      });
    },
    onError: (error) => {
      pushToast({
        tone: "negative",
        title: "Failed to skip scheduled entry",
        description: error instanceof Error ? error.message : "Skip failed.",
      });
    },
  });

  const deleteScheduledMutation = useMutation({
    mutationFn: async (scheduledId: string) => {
      const result = await commands.deleteScheduled(scheduledId);
      if (result.status === "error") {
        throw new Error(formatFinncaError(result.error));
      }
    },
    onMutate: (scheduledId) => setPendingDeleteScheduledId(scheduledId),
    onSettled: () => setPendingDeleteScheduledId(null),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: PLANNING_QUERY_KEY });
      pushToast({
        tone: "positive",
        title: "Schedule deleted",
        description: "The recurring schedule was removed.",
      });
    },
    onError: (error) => {
      pushToast({
        tone: "negative",
        title: "Failed to delete schedule",
        description: error instanceof Error ? error.message : "Delete failed.",
      });
    },
  });

  const budgets = budgetsQuery.data ?? [];
  const scheduledEntries = scheduledQuery.data ?? [];
  const accounts = accountsQuery.data ?? [];
  const currencies = currenciesQuery.data ?? [];
  const tags = tagsQuery.data ?? [];

  const existingPaths = useMemo(() => accounts.map((account) => account.path), [accounts]);
  const currencyByCode = useMemo(() => {
    const map = new Map<string, CurrencyDef>();
    for (const currency of currencies) {
      map.set(currency.code, currency);
    }
    return map;
  }, [currencies]);

  const budgetCounts = useMemo(() => {
    let active = 0;
    let onTrack = 0;
    let nearLimit = 0;
    let exceeded = 0;
    for (const budget of budgets) {
      if (budget.isActive) {
        active += 1;
      }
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

  const dueScheduledQueue = useMemo(
    () => scheduledEntries.filter((item) => item.isActive && (item.isOverdue || item.isDueToday)),
    [scheduledEntries],
  );

  return (
    <PageFrame>
      <PageHeader>
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-[15px] font-semibold leading-tight tracking-tight text-ink">
              Planning
            </h1>
            <Badge tone="accent" mono size="xs">
              {resolvedBaseCurrency}
            </Badge>
          </div>
          <p className="mt-0.5 text-[11px] text-ink-muted">
            Multi-currency prefix spending budgets with rollover carry and recurring journal
            schedules.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {activeTab === "budgets" ? (
            <Button
              type="button"
              variant="primary"
              size="xs"
              leftIcon={<Plus className="h-3.5 w-3.5" />}
              onClick={() => {
                setEditingBudget(null);
                setBudgetModalOpen(true);
              }}
            >
              New Budget
            </Button>
          ) : (
            <Button
              type="button"
              variant="primary"
              size="xs"
              leftIcon={<Plus className="h-3.5 w-3.5" />}
              onClick={() => {
                setEditingScheduled(null);
                setScheduledModalOpen(true);
              }}
            >
              New Schedule
            </Button>
          )}
        </div>
      </PageHeader>

      <Tabs
        value={activeTab}
        onValueChange={(value) => setActiveTab(value as PlanningTab)}
        className="flex min-h-0 flex-1 flex-col overflow-hidden"
      >
        <PageToolbar className="py-2">
          <TabsList variant="segmented" aria-label="Planning sections" className="h-7 p-0.5">
            <TabsTrigger value="budgets" className="h-6 px-2.5 text-[11px]">
              <span>Budgets</span>
              <Badge tone="neutral" mono size="xs">
                {budgets.length}
              </Badge>
            </TabsTrigger>
            <TabsTrigger value="scheduled" className="h-6 px-2.5 text-[11px]">
              <span>Scheduled</span>
              {dueScheduledQueue.length > 0 ? (
                <Badge tone="warning" mono size="xs">
                  {dueScheduledQueue.length} due
                </Badge>
              ) : (
                <Badge tone="neutral" mono size="xs">
                  {scheduledEntries.length}
                </Badge>
              )}
            </TabsTrigger>
          </TabsList>
        </PageToolbar>

        <PageBody scroll="panel">
          <TabsContent value="budgets" className="mt-0 space-y-4">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <Panel className="px-3.5 py-3">
                <div className="font-mono text-[10px] uppercase tracking-wider text-ink-muted">
                  Active Budgets
                </div>
                <div className="mt-1 font-mono text-base font-semibold text-ink tabular-nums">
                  {budgetCounts.active}
                </div>
              </Panel>
              <Panel className="px-3.5 py-3">
                <div className="font-mono text-[10px] uppercase tracking-wider text-ink-muted">
                  On Track
                </div>
                <div className="mt-1 font-mono text-base font-semibold text-accent tabular-nums">
                  {budgetCounts.onTrack}
                </div>
              </Panel>
              <Panel className="px-3.5 py-3">
                <div className="font-mono text-[10px] uppercase tracking-wider text-ink-muted">
                  Near Limit
                </div>
                <div className="mt-1 font-mono text-base font-semibold text-warning tabular-nums">
                  {budgetCounts.nearLimit}
                </div>
              </Panel>
              <Panel className="px-3.5 py-3">
                <div className="font-mono text-[10px] uppercase tracking-wider text-ink-muted">
                  Exceeded
                </div>
                <div className="mt-1 font-mono text-base font-semibold text-negative tabular-nums">
                  {budgetCounts.exceeded}
                </div>
              </Panel>
            </div>

            {budgetsQuery.isError && (
              <div
                role="alert"
                className="flex items-center justify-between gap-3 rounded-xs border border-negative-border bg-negative-subtle px-4 py-3 text-xs text-negative"
              >
                <span>
                  {budgetsQuery.error instanceof Error
                    ? budgetsQuery.error.message
                    : "Failed to load budgets."}
                </span>
                <Button size="xs" variant="secondary" onClick={() => void budgetsQuery.refetch()}>
                  Retry
                </Button>
              </div>
            )}

            {budgetsQuery.isLoading ? (
              <Panel className="px-4 py-12 text-center font-mono text-xs text-ink-muted">
                Evaluating path budgets...
              </Panel>
            ) : budgets.length === 0 ? (
              <Panel>
                <PanelBody className="flex flex-col items-center justify-center py-12 text-center">
                  <Target
                    aria-hidden="true"
                    className="mb-2.5 h-5 w-5 text-accent"
                    strokeWidth={1.5}
                  />
                  <p className="text-xs font-medium text-ink">No path budgets configured</p>
                  <p className="mt-1 max-w-md text-[11px] leading-relaxed text-ink-muted">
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
                    onClick={() => {
                      setEditingBudget(null);
                      setBudgetModalOpen(true);
                    }}
                  >
                    Create First Budget
                  </Button>
                </PanelBody>
              </Panel>
            ) : (
              <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                {budgets.map((budget) => {
                  const statusMeta = BUDGET_STATUS_META[budget.status];
                  const rawPct = Number(budget.usedPct);
                  const widthPct = Number.isFinite(rawPct) ? Math.max(0, Math.min(100, rawPct)) : 0;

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
                              onClick={() => {
                                setEditingBudget(budget);
                                setBudgetModalOpen(true);
                              }}
                            >
                              <Edit3 className="h-3.5 w-3.5" />
                            </Button>
                            <Button
                              type="button"
                              variant="icon"
                              size="xs"
                              aria-label={`Delete budget ${budget.accountPathPrefix}`}
                              loading={pendingDeleteBudgetId === budget.id}
                              onClick={() => deleteBudgetMutation.mutate(budget.id)}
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
                                "h-full rounded-none transition-all",
                                statusMeta.barClass,
                              )}
                              style={{ width: `${privacyMode ? 40 : widthPct}%` }}
                            />
                          </div>
                        </div>

                        <div className="grid grid-cols-3 gap-2 border-t border-hairline pt-2.5">
                          <div>
                            <div className="font-mono text-[10px] uppercase tracking-wider text-ink-muted">
                              Remaining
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
                              {formatMinorMoney(
                                budget.remainingMinor,
                                budget.exponent,
                                budget.symbol,
                                { privacyBlur: privacyMode },
                              )}
                            </div>
                          </div>

                          <div>
                            <div className="font-mono text-[10px] uppercase tracking-wider text-ink-muted">
                              Daily Safe Spend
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
                            <div className="font-mono text-[10px] uppercase tracking-wider text-ink-muted">
                              Window
                            </div>
                            <div className="mt-0.5 font-mono text-[11px] text-ink-secondary tabular-nums">
                              {budget.periodStart} → {budget.periodEnd}
                            </div>
                          </div>
                        </div>
                      </PanelBody>
                    </Panel>
                  );
                })}
              </div>
            )}
          </TabsContent>

          <TabsContent value="scheduled" className="mt-0 space-y-4">
            {scheduledQuery.isError && (
              <div
                role="alert"
                className="flex items-center justify-between gap-3 rounded-xs border border-negative-border bg-negative-subtle px-4 py-3 text-xs text-negative"
              >
                <span>
                  {scheduledQuery.error instanceof Error
                    ? scheduledQuery.error.message
                    : "Failed to load scheduled entries."}
                </span>
                <Button size="xs" variant="secondary" onClick={() => void scheduledQuery.refetch()}>
                  Retry
                </Button>
              </div>
            )}

            {dueScheduledQueue.length > 0 && (
              <Panel className="border-warning-border">
                <PanelHeader
                  title={
                    <span className="inline-flex items-center gap-2">
                      <AlertTriangle aria-hidden="true" className="h-4 w-4 text-warning" />
                      <span>Due & Overdue Queue</span>
                      <Badge tone="warning" mono size="xs">
                        {dueScheduledQueue.length}
                      </Badge>
                    </span>
                  }
                  description="Post due templates to the ledger immediately or skip to the next scheduled interval."
                />
                <PanelBody compact className="divide-y divide-hairline">
                  {dueScheduledQueue.map((item) => {
                    const dueBadge = getDueBadge(item);
                    const amountText = formatScheduledDisplayAmount(
                      item,
                      currencyByCode,
                      resolvedBaseCurrency,
                      privacyMode,
                    );

                    return (
                      <div
                        key={item.id}
                        className="flex flex-wrap items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0"
                      >
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-xs font-medium text-ink">{item.title}</span>
                            <Badge tone={dueBadge.tone} mono size="xs">
                              {dueBadge.label}
                            </Badge>
                            <Badge tone="neutral" size="xs">
                              {item.frequency}
                            </Badge>
                            <span className="font-mono text-[11px] text-ink-muted tabular-nums">
                              Due {item.nextDueDate}
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-ink-muted">
                            <AccountPathDisplay path={item.fromAccountPath} compact />
                            <span>→</span>
                            <AccountPathDisplay path={item.toAccountPath} compact />
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-2">
                          <span className="font-mono text-xs font-medium text-ink tabular-nums">
                            {amountText}
                          </span>
                          <Button
                            type="button"
                            variant="primary"
                            size="xs"
                            leftIcon={<Play className="h-3 w-3" />}
                            loading={pendingPostScheduledId === item.id}
                            onClick={() => postScheduledMutation.mutate(item.id)}
                          >
                            Post Now
                          </Button>
                          <Button
                            type="button"
                            variant="secondary"
                            size="xs"
                            leftIcon={<SkipForward className="h-3 w-3" />}
                            loading={pendingSkipScheduledId === item.id}
                            onClick={() => skipScheduledMutation.mutate(item.id)}
                          >
                            Skip
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </PanelBody>
              </Panel>
            )}

            <Panel>
              <PanelHeader
                title="Recurring Scheduled Entries"
                description="Configured recurring transaction templates ordered by next due date."
                actions={
                  <Badge tone="neutral" mono size="xs">
                    {scheduledEntries.length} total
                  </Badge>
                }
              />
              <PanelBody compact>
                {scheduledQuery.isLoading ? (
                  <div className="py-10 text-center font-mono text-xs text-ink-muted">
                    Loading scheduled entries...
                  </div>
                ) : scheduledEntries.length === 0 ? (
                  <div className="flex flex-col items-center justify-center py-10 text-center">
                    <CalendarClock
                      aria-hidden="true"
                      className="mb-2.5 h-5 w-5 text-accent"
                      strokeWidth={1.5}
                    />
                    <p className="text-xs font-medium text-ink">
                      No recurring schedules configured
                    </p>
                    <p className="mt-1 max-w-md text-[11px] text-ink-muted">
                      Define recurring bills, payroll, subscriptions, or transfers for 1-click
                      journal posting.
                    </p>
                    <Button
                      type="button"
                      variant="primary"
                      size="sm"
                      className="mt-4"
                      leftIcon={<Plus className="h-3.5 w-3.5" />}
                      onClick={() => {
                        setEditingScheduled(null);
                        setScheduledModalOpen(true);
                      }}
                    >
                      Create First Schedule
                    </Button>
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[780px] border-collapse text-left text-xs">
                      <thead>
                        <tr className="border-b border-hairline font-mono text-[10px] uppercase tracking-wider text-ink-muted">
                          <th className="px-3 py-2 font-medium">Schedule</th>
                          <th className="px-3 py-2 font-medium">Due</th>
                          <th className="px-3 py-2 font-medium">Flow</th>
                          <th className="px-3 py-2 text-right font-medium">Amount</th>
                          <th className="px-3 py-2 text-right font-medium">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-hairline">
                        {scheduledEntries.map((item) => {
                          const dueBadge = getDueBadge(item);
                          const amountText = formatScheduledDisplayAmount(
                            item,
                            currencyByCode,
                            resolvedBaseCurrency,
                            privacyMode,
                          );
                          return (
                            <tr
                              key={item.id}
                              className={cn("hover:bg-hover/40", !item.isActive && "opacity-65")}
                            >
                              <td className="px-3 py-2.5">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="font-medium text-ink">{item.title}</span>
                                  <Badge tone="neutral" size="xs">
                                    {item.frequency}
                                  </Badge>
                                  <Badge tone="neutral" size="xs">
                                    {item.template.kind}
                                  </Badge>
                                </div>
                                {(item.template.payee || item.template.description) && (
                                  <div className="mt-0.5 truncate text-[11px] text-ink-muted">
                                    {[item.template.payee, item.template.description]
                                      .filter(Boolean)
                                      .join(" · ")}
                                  </div>
                                )}
                              </td>
                              <td className="px-3 py-2.5">
                                <div className="flex flex-col items-start gap-1">
                                  <span className="font-mono text-[11px] text-ink tabular-nums">
                                    {item.nextDueDate}
                                  </span>
                                  <Badge tone={dueBadge.tone} mono size="xs">
                                    {dueBadge.label}
                                  </Badge>
                                </div>
                              </td>
                              <td className="px-3 py-2.5">
                                <div className="flex flex-col gap-0.5">
                                  <AccountPathDisplay path={item.fromAccountPath} compact />
                                  <AccountPathDisplay path={item.toAccountPath} compact />
                                </div>
                              </td>
                              <td className="px-3 py-2.5 text-right font-mono font-medium text-ink tabular-nums">
                                {amountText}
                              </td>
                              <td className="px-3 py-2.5 text-right">
                                <div className="inline-flex items-center gap-1">
                                  <Button
                                    type="button"
                                    variant="secondary"
                                    size="xs"
                                    aria-label={`Post scheduled entry ${item.title}`}
                                    loading={pendingPostScheduledId === item.id}
                                    onClick={() => postScheduledMutation.mutate(item.id)}
                                  >
                                    Post
                                  </Button>
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="xs"
                                    aria-label={`Skip scheduled entry ${item.title}`}
                                    loading={pendingSkipScheduledId === item.id}
                                    onClick={() => skipScheduledMutation.mutate(item.id)}
                                  >
                                    Skip
                                  </Button>
                                  <Button
                                    type="button"
                                    variant="icon"
                                    size="xs"
                                    aria-label={`Edit schedule ${item.title}`}
                                    onClick={() => {
                                      setEditingScheduled(item);
                                      setScheduledModalOpen(true);
                                    }}
                                  >
                                    <Edit3 className="h-3.5 w-3.5" />
                                  </Button>
                                  <Button
                                    type="button"
                                    variant="icon"
                                    size="xs"
                                    aria-label={`Delete schedule ${item.title}`}
                                    loading={pendingDeleteScheduledId === item.id}
                                    onClick={() => deleteScheduledMutation.mutate(item.id)}
                                    className="hover:text-negative"
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                  </Button>
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </PanelBody>
            </Panel>
          </TabsContent>
        </PageBody>
      </Tabs>

      <BudgetModal
        open={budgetModalOpen}
        onOpenChange={(nextOpen) => {
          setBudgetModalOpen(nextOpen);
          if (!nextOpen) {
            setEditingBudget(null);
          }
        }}
        editingBudget={editingBudget}
        existingPaths={existingPaths}
        baseCurrency={resolvedBaseCurrency}
      />

      <ScheduledModal
        open={scheduledModalOpen}
        onOpenChange={(nextOpen) => {
          setScheduledModalOpen(nextOpen);
          if (!nextOpen) {
            setEditingScheduled(null);
          }
        }}
        editingScheduled={editingScheduled}
        accounts={accounts}
        currencies={currencies}
        tags={tags}
        baseCurrency={resolvedBaseCurrency}
      />
    </PageFrame>
  );
}
