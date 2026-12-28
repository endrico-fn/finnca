import {
  Calendar as CalendarIcon,
  ChevronLeft,
  ChevronRight,
  FastForward,
  Play,
  Plus,
  SkipForward,
} from "lucide-react";
import { useMemo, useState } from "react";
import {
  AccountPathDisplay,
  Badge,
  Button,
  KpiCard,
  Panel,
  PanelBody,
  PanelHeader,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui";
import type { CurrencyDef, ScheduledEntryItem } from "@/lib/bindings";
import { cn } from "@/lib/cn";
import { formatDisplayDate, getTodayIsoDate } from "@/lib/dates";
import { formatMinorBigIntMoney, PRIVACY_MASK } from "@/lib/money";
import { useUiStore } from "@/stores/uiStore";
import {
  buildMonthCalendarModel,
  type CurrencyTotalBucket,
  shiftMonthKey,
  WEEKDAY_HEADERS,
} from "./planningCalendar";
import { formatScheduledDisplayAmount, getDueBadge } from "./planningUtils";

export interface ScheduledCalendarViewProps {
  scheduledEntries: readonly ScheduledEntryItem[];
  dueScheduledQueue: readonly ScheduledEntryItem[];
  currencyByCode: ReadonlyMap<string, CurrencyDef>;
  resolvedBaseCurrency: string;
  privacyMode: boolean;
  pendingPostScheduledId: string | null;
  pendingSkipScheduledId: string | null;
  isBatchPosting: boolean;
  onPostNow: (scheduledId: string) => void;
  onSkip: (scheduledId: string) => void;
  onPostAllDue: () => void;
  onEditSchedule: (item: ScheduledEntryItem) => void;
  onCreateScheduleOnDate: (isoDate: string) => void;
}

function formatBucketTotals(
  buckets: readonly CurrencyTotalBucket[],
  currencyByCode: ReadonlyMap<string, CurrencyDef>,
  fallbackCurrency: string,
  privacyMode: boolean,
  options?: { showSign?: boolean },
): string {
  if (privacyMode) {
    return PRIVACY_MASK;
  }
  if (buckets.length === 0) {
    const ccy = currencyByCode.get(fallbackCurrency);
    return formatMinorBigIntMoney(0n, ccy?.exponent ?? 2, ccy?.symbol ?? fallbackCurrency);
  }
  return buckets
    .map((bucket) => {
      const ccy = currencyByCode.get(bucket.currencyCode);
      return formatMinorBigIntMoney(
        bucket.amountMinor,
        ccy?.exponent ?? 2,
        ccy?.symbol ?? bucket.currencyCode,
        options,
      );
    })
    .join(" + ");
}

export function ScheduledCalendarView({
  scheduledEntries,
  dueScheduledQueue,
  currencyByCode,
  resolvedBaseCurrency,
  privacyMode,
  pendingPostScheduledId,
  pendingSkipScheduledId,
  isBatchPosting,
  onPostNow,
  onSkip,
  onPostAllDue,
  onEditSchedule,
  onCreateScheduleOnDate,
}: ScheduledCalendarViewProps) {
  const dateFormat = useUiStore((state) => state.dateFormat);
  const todayIso = getTodayIsoDate();
  const [monthKey, setMonthKey] = useState(() => todayIso.slice(0, 7));
  const [selectedDate, setSelectedDate] = useState(todayIso);

  const model = useMemo(
    () =>
      buildMonthCalendarModel(
        scheduledEntries,
        monthKey,
        todayIso,
        resolvedBaseCurrency,
        (code) => currencyByCode.get(code)?.exponent ?? 2,
      ),
    [currencyByCode, monthKey, resolvedBaseCurrency, scheduledEntries, todayIso],
  );

  const selectedOccurrences = model.occurrencesByDate.get(selectedDate) ?? [];
  const rowCount = Math.max(1, Math.ceil(model.cells.length / 7));

  const handleShiftMonth = (delta: number) => {
    const nextMonth = shiftMonthKey(monthKey, delta);
    setMonthKey(nextMonth);
    setSelectedDate(`${nextMonth}-01`);
  };

  const handleJumpToday = () => {
    setMonthKey(todayIso.slice(0, 7));
    setSelectedDate(todayIso);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-[var(--space-section-gap)] overflow-hidden">
      <div className="grid shrink-0 grid-cols-2 gap-[var(--space-section-gap)] sm:grid-cols-4">
        <KpiCard
          label="Due / Overdue"
          value={dueScheduledQueue.length}
          valueClassName={dueScheduledQueue.length > 0 ? "text-warning" : "text-ink"}
        />
        <KpiCard
          label="Projected Inflow"
          value={formatBucketTotals(
            model.inflowTotals,
            currencyByCode,
            resolvedBaseCurrency,
            privacyMode,
          )}
          valueClassName="text-positive"
        />
        <KpiCard
          label="Projected Outflow"
          value={formatBucketTotals(
            model.outflowTotals,
            currencyByCode,
            resolvedBaseCurrency,
            privacyMode,
          )}
          valueClassName="text-negative"
        />
        <KpiCard
          label="Projected Net"
          value={formatBucketTotals(
            model.netTotals,
            currencyByCode,
            resolvedBaseCurrency,
            privacyMode,
            { showSign: true },
          )}
          valueClassName="text-ink"
        />
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-1 gap-[var(--space-section-gap)] lg:grid-cols-[minmax(0,1.5fr)_minmax(300px,1fr)]">
        <Panel className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <PanelHeader
            className="shrink-0"
            title={
              <span className="inline-flex items-center gap-2">
                <CalendarIcon aria-hidden="true" className="h-3.5 w-3.5 text-accent" />
                <span>{model.monthLabel}</span>
                <Badge tone="neutral" mono size="xs">
                  {model.totalOccurrences} scheduled
                </Badge>
              </span>
            }
            actions={
              <div className="flex flex-wrap items-center gap-1.5">
                {dueScheduledQueue.length > 0 && (
                  <Button
                    type="button"
                    size="xs"
                    variant="primary"
                    leftIcon={<FastForward className="h-3 w-3" />}
                    loading={isBatchPosting}
                    onClick={onPostAllDue}
                  >
                    Post All Due ({dueScheduledQueue.length})
                  </Button>
                )}
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  aria-label="Previous month"
                  leftIcon={<ChevronLeft className="h-3.5 w-3.5" />}
                  onClick={() => handleShiftMonth(-1)}
                />
                <Button type="button" size="xs" variant="secondary" onClick={handleJumpToday}>
                  Today
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  aria-label="Next month"
                  rightIcon={<ChevronRight className="h-3.5 w-3.5" />}
                  onClick={() => handleShiftMonth(1)}
                />
              </div>
            }
          />

          <div className="grid shrink-0 grid-cols-7 border-b border-hairline bg-elevated/60 font-mono text-caption uppercase tracking-wider text-ink-muted">
            {WEEKDAY_HEADERS.map((day) => (
              <div key={day} className="px-2 py-1 text-center font-medium">
                {day}
              </div>
            ))}
          </div>

          <div
            className="grid min-h-0 flex-1 grid-cols-7 divide-x divide-y divide-hairline bg-canvas"
            style={{ gridTemplateRows: `repeat(${rowCount}, minmax(0, 1fr))` }}
          >
            {model.cells.map((cell) => {
              const isSelected = cell.date === selectedDate;
              return (
                <button
                  key={cell.date}
                  type="button"
                  aria-label={cell.date}
                  onClick={() => setSelectedDate(cell.date)}
                  aria-pressed={isSelected}
                  className={cn(
                    "flex min-h-0 cursor-pointer flex-col items-stretch justify-between overflow-hidden p-1.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent",
                    cell.inMonth
                      ? "bg-surface/40 hover:bg-hover/55"
                      : "bg-canvas/70 opacity-45 hover:opacity-75",
                    isSelected && "ring-1 ring-inset ring-accent bg-accent-subtle/20",
                  )}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span
                      className={cn(
                        "inline-flex h-5 min-w-5 items-center justify-center rounded-xs px-1 font-mono text-caption tabular-nums",
                        cell.isToday
                          ? "bg-accent text-ink-inverse font-semibold"
                          : cell.inMonth
                            ? "text-ink-secondary"
                            : "text-ink-muted",
                      )}
                    >
                      {cell.dayOfMonth}
                    </span>
                    {cell.occurrences.length > 0 && (
                      <span className="font-mono text-micro text-ink-muted tabular-nums">
                        {cell.occurrences.length}
                      </span>
                    )}
                  </div>

                  <div className="mt-1 space-y-0.5 overflow-hidden">
                    {cell.occurrences.slice(0, 2).map((occ) => {
                      const toneClass =
                        occ.isLiveNextDue && occ.schedule.isOverdue
                          ? "border-negative-border bg-negative-subtle text-negative"
                          : occ.isLiveNextDue && occ.schedule.isDueToday
                            ? "border-warning-border bg-warning-subtle text-warning"
                            : occ.schedule.template.kind === "Income"
                              ? "border-positive-border bg-positive-subtle text-positive"
                              : "border-accent-border bg-accent-subtle text-accent";
                      return (
                        <Tooltip key={`${occ.schedule.id}-${occ.occurrenceDate}`}>
                          <TooltipTrigger asChild>
                            <div
                              className={cn(
                                "truncate rounded-xs border px-1 py-0.5 font-mono text-micro leading-tight",
                                toneClass,
                                occ.isProjected && "opacity-75",
                              )}
                            >
                              {occ.schedule.title}
                            </div>
                          </TooltipTrigger>
                          <TooltipContent>
                            {`${occ.schedule.title} (${occ.isProjected ? "Projected" : "Due"})`}
                          </TooltipContent>
                        </Tooltip>
                      );
                    })}
                    {cell.occurrences.length > 2 && (
                      <div className="px-0.5 font-mono text-micro text-ink-muted">
                        +{cell.occurrences.length - 2} more
                      </div>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        </Panel>

        <Panel className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <PanelHeader
            className="shrink-0"
            title={`Agenda · ${formatDisplayDate(selectedDate, dateFormat)}`}
            description={
              selectedOccurrences.length === 0
                ? "No active recurrences fall on this date."
                : `${selectedOccurrences.length} occurrence(s) scheduled for this date.`
            }
            actions={
              <Button
                type="button"
                size="xs"
                variant="secondary"
                leftIcon={<Plus className="h-3 w-3" />}
                onClick={() => onCreateScheduleOnDate(selectedDate)}
              >
                Schedule Here
              </Button>
            }
          />
          <PanelBody compact className="flex-1 space-y-2 overflow-y-auto">
            {selectedOccurrences.length === 0 ? (
              <div className="flex flex-col items-center justify-center rounded-xs border border-dashed border-hairline px-4 py-8 text-center">
                <p className="text-xs text-ink-muted">No entries scheduled on {selectedDate}.</p>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  className="mt-2"
                  leftIcon={<Plus className="h-3 w-3" />}
                  onClick={() => onCreateScheduleOnDate(selectedDate)}
                >
                  Schedule on {selectedDate}
                </Button>
              </div>
            ) : (
              selectedOccurrences.map((occ) => {
                const { schedule } = occ;
                const dueBadge = getDueBadge(schedule);
                const amountText = formatScheduledDisplayAmount(
                  schedule,
                  currencyByCode,
                  resolvedBaseCurrency,
                  privacyMode,
                );
                return (
                  <div
                    key={`${schedule.id}-${occ.occurrenceDate}`}
                    className="space-y-2 rounded-xs border border-hairline bg-canvas p-2.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="truncate text-xs font-medium text-ink">
                            {schedule.title}
                          </span>
                          <Badge
                            tone={occ.isLiveNextDue ? dueBadge.tone : "neutral"}
                            mono
                            size="xs"
                          >
                            {occ.isLiveNextDue ? dueBadge.label : "Projected"}
                          </Badge>
                          <Badge tone="neutral" size="xs">
                            {schedule.frequency}
                          </Badge>
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-1 text-label text-ink-muted">
                          <AccountPathDisplay path={schedule.fromAccountPath} compact />
                          <span>→</span>
                          <AccountPathDisplay path={schedule.toAccountPath} compact />
                        </div>
                      </div>
                      <span
                        className={cn(
                          "shrink-0 font-mono text-xs font-semibold tabular-nums",
                          schedule.template.kind === "Income" ? "text-positive" : "text-ink",
                        )}
                      >
                        {amountText}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center justify-end gap-1.5 border-t border-hairline pt-2">
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        onClick={() => onEditSchedule(schedule)}
                      >
                        Edit
                      </Button>
                      {occ.isLiveNextDue && (
                        <>
                          <Button
                            type="button"
                            size="xs"
                            variant="ghost"
                            leftIcon={<SkipForward className="h-3 w-3" />}
                            loading={pendingSkipScheduledId === schedule.id}
                            disabled={isBatchPosting || pendingPostScheduledId === schedule.id}
                            onClick={() => onSkip(schedule.id)}
                          >
                            Skip
                          </Button>
                          <Button
                            type="button"
                            size="xs"
                            variant="primary"
                            leftIcon={<Play className="h-3 w-3" />}
                            loading={pendingPostScheduledId === schedule.id}
                            disabled={isBatchPosting || pendingSkipScheduledId === schedule.id}
                            onClick={() => onPostNow(schedule.id)}
                          >
                            Post Now
                          </Button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </PanelBody>
        </Panel>
      </div>
    </div>
  );
}
