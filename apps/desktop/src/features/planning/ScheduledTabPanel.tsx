import { useMutation } from "@tanstack/react-query";
import {
  AlertTriangle,
  CalendarClock,
  Edit3,
  FastForward,
  Play,
  Plus,
  SkipForward,
  Trash2,
} from "lucide-react";
import { useState } from "react";
import {
  AccountPathDisplay,
  AlertBanner,
  Badge,
  Button,
  ConfirmDialog,
  EmptyState,
  LoadingState,
  Panel,
  PanelBody,
  PanelHeader,
  SegmentedControl,
} from "@/components/ui";
import { ACCOUNTS_QUERY_KEY } from "@/features/accounts/queryKeys";
import { LEDGER_QUERY_KEY } from "@/features/ledger/queryKeys";
import { expectOk, FinncaIpcError } from "@/lib/api";
import { type CurrencyDef, commands, type ScheduledEntryItem } from "@/lib/bindings";
import { cn } from "@/lib/cn";
import { formatDisplayDate } from "@/lib/dates";
import { formatFinncaError } from "@/lib/format";
import { queryClient } from "@/lib/queryClient";
import { REPORTS_QUERY_KEY } from "@/lib/queryKeys";
import { useUiStore } from "@/stores/uiStore";
import { formatScheduledDisplayAmount, getDueBadge } from "./planningUtils";
import { PLANNING_QUERY_KEY } from "./queryKeys";
import { ScheduledCalendarView } from "./ScheduledCalendarView";

export type ScheduledViewMode = "list" | "calendar";

export const SCHEDULED_VIEW_MODE_OPTIONS: ReadonlyArray<{
  value: ScheduledViewMode;
  label: string;
}> = [
  { value: "list", label: "List" },
  { value: "calendar", label: "Calendar" },
];

export interface ScheduledTabPanelProps {
  scheduledEntries: readonly ScheduledEntryItem[];
  dueScheduledQueue: readonly ScheduledEntryItem[];
  currencyByCode: ReadonlyMap<string, CurrencyDef>;
  resolvedBaseCurrency: string;
  privacyMode: boolean;
  isLoading: boolean;
  isError: boolean;
  error: unknown;
  onRetry: () => void;
  onCreateSchedule: () => void;
  onCreateScheduleOnDate?: (isoDate: string) => void;
  onEditSchedule: (item: ScheduledEntryItem) => void;
  viewMode?: ScheduledViewMode;
  onViewModeChange?: (mode: ScheduledViewMode) => void;
  hideViewSwitcher?: boolean;
}

export function ScheduledTabPanel({
  scheduledEntries,
  dueScheduledQueue,
  currencyByCode,
  resolvedBaseCurrency,
  privacyMode,
  isLoading,
  isError,
  error,
  onRetry,
  onCreateSchedule,
  onCreateScheduleOnDate,
  onEditSchedule,
  viewMode: controlledViewMode,
  onViewModeChange,
  hideViewSwitcher = false,
}: ScheduledTabPanelProps) {
  const pushToast = useUiStore((state) => state.pushToast);
  const dateFormat = useUiStore((state) => state.dateFormat);

  const [internalViewMode, setInternalViewMode] = useState<ScheduledViewMode>("list");
  const viewMode = controlledViewMode ?? internalViewMode;
  const setViewMode = onViewModeChange ?? setInternalViewMode;
  const [pendingDeleteScheduledId, setPendingDeleteScheduledId] = useState<string | null>(null);
  const [confirmDeleteSchedule, setConfirmDeleteSchedule] = useState<ScheduledEntryItem | null>(
    null,
  );
  const [pendingPostScheduledId, setPendingPostScheduledId] = useState<string | null>(null);
  const [pendingSkipScheduledId, setPendingSkipScheduledId] = useState<string | null>(null);

  const postScheduledMutation = useMutation({
    mutationFn: async (scheduledId: string) =>
      expectOk(await commands.postScheduledNow(scheduledId, null)),
    onMutate: (scheduledId) => setPendingPostScheduledId(scheduledId),
    onSettled: () => setPendingPostScheduledId(null),
    onSuccess: async (entry) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: PLANNING_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: LEDGER_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: ACCOUNTS_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: REPORTS_QUERY_KEY }),
      ]);
      pushToast({
        tone: "positive",
        title: "Scheduled entry posted",
        description: entry.description || entry.payee || entry.entryDate,
      });
    },
    onError: (err) => {
      pushToast({
        tone: "negative",
        title: "Failed to post scheduled entry",
        description: err instanceof Error ? err.message : "Post failed.",
      });
    },
  });

  const postAllDueMutation = useMutation({
    mutationFn: async (items: readonly ScheduledEntryItem[]) => {
      let postedCount = 0;
      let failedError: string | null = null;
      for (const item of items) {
        const result = await commands.postScheduledNow(item.id, null);
        if (result.status === "error") {
          if (result.error.code === "VaultLocked") {
            throw new FinncaIpcError(result.error);
          }
          failedError = formatFinncaError(result.error);
          break;
        }
        postedCount += 1;
      }
      return { postedCount, total: items.length, failedError };
    },
    onSuccess: async ({ postedCount, total, failedError }) => {
      if (postedCount > 0) {
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: PLANNING_QUERY_KEY }),
          queryClient.invalidateQueries({ queryKey: LEDGER_QUERY_KEY }),
          queryClient.invalidateQueries({ queryKey: ACCOUNTS_QUERY_KEY }),
          queryClient.invalidateQueries({ queryKey: REPORTS_QUERY_KEY }),
        ]);
      }
      if (failedError) {
        pushToast({
          tone: "negative",
          title:
            postedCount > 0
              ? `Posted ${postedCount} of ${total} due schedule(s)`
              : "Batch scheduled post stopped",
          description: failedError,
        });
        return;
      }
      pushToast({
        tone: "positive",
        title: `Posted ${postedCount} due schedule(s)`,
        description: "All due and overdue recurring entries were posted to the ledger.",
      });
    },
    onError: (err) => {
      pushToast({
        tone: "negative",
        title: "Batch scheduled post stopped",
        description: err instanceof Error ? err.message : "Failed while posting due schedules.",
      });
    },
  });

  const skipScheduledMutation = useMutation({
    mutationFn: async (scheduledId: string) => expectOk(await commands.skipScheduled(scheduledId)),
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
    onError: (err) => {
      pushToast({
        tone: "negative",
        title: "Failed to skip scheduled entry",
        description: err instanceof Error ? err.message : "Skip failed.",
      });
    },
  });

  const deleteScheduledMutation = useMutation({
    mutationFn: async (scheduledId: string) => {
      expectOk(await commands.deleteScheduled(scheduledId));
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
    onError: (err) => {
      pushToast({
        tone: "negative",
        title: "Failed to delete schedule",
        description: err instanceof Error ? err.message : "Delete failed.",
      });
    },
  });

  const isCalendarMode = viewMode === "calendar";

  return (
    <div
      className={
        isCalendarMode
          ? "flex min-h-0 flex-1 flex-col gap-[var(--space-section-gap)] overflow-hidden"
          : "space-y-[var(--space-section-gap)]"
      }
    >
      {(!hideViewSwitcher || (!isCalendarMode && dueScheduledQueue.length > 0)) && (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
          {!hideViewSwitcher ? (
            <div className="flex items-center gap-2 text-xs text-ink-muted">
              <SegmentedControl
                ariaLabel="Scheduled view mode"
                options={SCHEDULED_VIEW_MODE_OPTIONS}
                value={viewMode}
                onValueChange={setViewMode}
              />
              <span className="hidden font-mono text-label sm:inline">
                {scheduledEntries.length} total schedule(s)
              </span>
            </div>
          ) : (
            <span className="font-mono text-label text-ink-muted">
              {scheduledEntries.length} total schedule(s)
            </span>
          )}

          {!isCalendarMode && dueScheduledQueue.length > 0 && (
            <Button
              type="button"
              variant="primary"
              size="xs"
              leftIcon={<FastForward className="h-3.5 w-3.5" />}
              loading={postAllDueMutation.isPending}
              onClick={() => postAllDueMutation.mutate(dueScheduledQueue)}
            >
              Post All Due ({dueScheduledQueue.length})
            </Button>
          )}
        </div>
      )}

      {isError && (
        <AlertBanner tone="negative" onRetry={onRetry} className="shrink-0 px-4 py-3">
          {error instanceof Error ? error.message : "Failed to load scheduled entries."}
        </AlertBanner>
      )}

      {viewMode === "calendar" ? (
        isLoading ? (
          <LoadingState framed label="Loading scheduled calendar..." />
        ) : (
          <ScheduledCalendarView
            scheduledEntries={scheduledEntries}
            dueScheduledQueue={dueScheduledQueue}
            currencyByCode={currencyByCode}
            resolvedBaseCurrency={resolvedBaseCurrency}
            privacyMode={privacyMode}
            pendingPostScheduledId={pendingPostScheduledId}
            pendingSkipScheduledId={pendingSkipScheduledId}
            isBatchPosting={postAllDueMutation.isPending}
            onPostNow={(id) => postScheduledMutation.mutate(id)}
            onSkip={(id) => skipScheduledMutation.mutate(id)}
            onPostAllDue={() => postAllDueMutation.mutate(dueScheduledQueue)}
            onEditSchedule={onEditSchedule}
            onCreateScheduleOnDate={(isoDate) =>
              onCreateScheduleOnDate ? onCreateScheduleOnDate(isoDate) : onCreateSchedule()
            }
          />
        )
      ) : (
        <>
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
                          <span className="font-mono text-label text-ink-muted tabular-nums">
                            Due {formatDisplayDate(item.nextDueDate, dateFormat)}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 text-label text-ink-muted">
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
              {isLoading ? (
                <LoadingState label="Loading scheduled entries..." />
              ) : scheduledEntries.length === 0 ? (
                <EmptyState
                  icon={
                    <CalendarClock
                      aria-hidden="true"
                      className="h-5 w-5 text-accent"
                      strokeWidth={1.5}
                    />
                  }
                  title="No recurring schedules configured"
                  description="Define recurring bills, payroll, subscriptions, or transfers for 1-click journal posting."
                  action={
                    <Button
                      type="button"
                      variant="primary"
                      size="sm"
                      leftIcon={<Plus className="h-3.5 w-3.5" />}
                      onClick={onCreateSchedule}
                    >
                      Create First Schedule
                    </Button>
                  }
                />
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[780px] border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-hairline font-mono text-caption uppercase tracking-wider text-ink-muted">
                        <th className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] font-medium">
                          Schedule
                        </th>
                        <th className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] font-medium">
                          Due
                        </th>
                        <th className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] font-medium">
                          Flow
                        </th>
                        <th className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right font-medium">
                          Amount
                        </th>
                        <th className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right font-medium">
                          Actions
                        </th>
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
                            <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)]">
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
                                <div className="mt-0.5 truncate text-label text-ink-muted">
                                  {[item.template.payee, item.template.description]
                                    .filter(Boolean)
                                    .join(" · ")}
                                </div>
                              )}
                            </td>
                            <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)]">
                              <div className="flex flex-col items-start gap-1">
                                <span className="font-mono text-label text-ink tabular-nums">
                                  {formatDisplayDate(item.nextDueDate, dateFormat)}
                                </span>
                                <Badge tone={dueBadge.tone} mono size="xs">
                                  {dueBadge.label}
                                </Badge>
                              </div>
                            </td>
                            <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)]">
                              <div className="flex flex-col gap-0.5">
                                <AccountPathDisplay path={item.fromAccountPath} compact />
                                <AccountPathDisplay path={item.toAccountPath} compact />
                              </div>
                            </td>
                            <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right font-mono font-medium text-ink tabular-nums">
                              {amountText}
                            </td>
                            <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right">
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
                                  onClick={() => onEditSchedule(item)}
                                >
                                  <Edit3 className="h-3.5 w-3.5" />
                                </Button>
                                <Button
                                  type="button"
                                  variant="icon"
                                  size="xs"
                                  aria-label={`Delete schedule ${item.title}`}
                                  loading={pendingDeleteScheduledId === item.id}
                                  onClick={() => setConfirmDeleteSchedule(item)}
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
        </>
      )}

      <ConfirmDialog
        open={Boolean(confirmDeleteSchedule)}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            setConfirmDeleteSchedule(null);
          }
        }}
        title="Delete Scheduled Entry"
        description={
          confirmDeleteSchedule
            ? `Delete recurring schedule "${confirmDeleteSchedule.title}"? Previously posted journal entries remain in the ledger.`
            : ""
        }
        loading={deleteScheduledMutation.isPending}
        onConfirm={() => {
          if (confirmDeleteSchedule) {
            deleteScheduledMutation.mutate(confirmDeleteSchedule.id, {
              onSuccess: () => setConfirmDeleteSchedule(null),
            });
          }
        }}
      />
    </div>
  );
}
