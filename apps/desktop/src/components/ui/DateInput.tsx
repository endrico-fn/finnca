import { Calendar, ChevronLeft, ChevronRight, X } from "lucide-react";
import { Popover as PopoverPrimitive } from "radix-ui";
import { type KeyboardEvent, type Ref, useEffect, useMemo, useRef, useState } from "react";
import { cn } from "@/lib/cn";
import { getTodayIsoDate, isValidIsoDate } from "@/lib/dates";
import { Input } from "./Input";

export interface DateInputProps {
  id?: string;
  ariaLabel?: string;
  ariaDescribedBy?: string;
  value: string;
  onValueChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  invalid?: boolean;
  inputSize?: "sm" | "md";
  containerClassName?: string;
  clearable?: boolean;
  ref?: Ref<HTMLInputElement>;
}

const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

const WEEKDAYS = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"] as const;

const DAY_MS = 86_400_000;

function parseMonthAnchor(isoDate: string): { year: number; month: number } {
  const valid = isValidIsoDate(isoDate) ? isoDate : getTodayIsoDate();
  return {
    year: Number(valid.slice(0, 4)),
    month: Number(valid.slice(5, 7)) - 1,
  };
}

function isoFromUtcDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function utcDateFromIso(iso: string): Date | null {
  if (!isValidIsoDate(iso)) {
    return null;
  }
  return new Date(`${iso}T00:00:00.000Z`);
}

function buildCalendarDays(
  year: number,
  month: number,
): Array<{ iso: string; day: number; inMonth: boolean }> {
  const firstWeekday = new Date(Date.UTC(year, month, 1)).getUTCDay();
  const gridStartUtc = Date.UTC(year, month, 1 - firstWeekday);
  const cells: Array<{ iso: string; day: number; inMonth: boolean }> = [];
  for (let i = 0; i < 42; i += 1) {
    const dt = new Date(gridStartUtc + i * DAY_MS);
    cells.push({
      iso: isoFromUtcDate(dt),
      day: dt.getUTCDate(),
      inMonth: dt.getUTCFullYear() === year && dt.getUTCMonth() === month,
    });
  }
  return cells;
}

export function DateInput({
  id,
  ariaLabel,
  ariaDescribedBy,
  value,
  onValueChange,
  placeholder = "YYYY-MM-DD",
  disabled = false,
  invalid = false,
  inputSize = "md",
  containerClassName,
  clearable = false,
  ref,
}: DateInputProps) {
  const [open, setOpen] = useState(false);
  const [viewMonth, setViewMonth] = useState(() => parseMonthAnchor(value));
  const [focusedIso, setFocusedIso] = useState(() =>
    isValidIsoDate(value) ? value : getTodayIsoDate(),
  );
  const dayRefs = useRef(new Map<string, HTMLButtonElement>());
  const shouldFocusDayRef = useRef(false);
  const todayIso = getTodayIsoDate();

  const days = useMemo(
    () => buildCalendarDays(viewMonth.year, viewMonth.month),
    [viewMonth.year, viewMonth.month],
  );

  const focusTargetIso = days.some((cell) => cell.iso === focusedIso)
    ? focusedIso
    : (days.find((cell) => cell.inMonth)?.iso ?? focusedIso);

  useEffect(() => {
    if (!open || !shouldFocusDayRef.current) {
      return;
    }
    shouldFocusDayRef.current = false;
    dayRefs.current.get(focusTargetIso)?.focus();
  }, [open, focusTargetIso]);

  const handleOpenChange = (nextOpen: boolean) => {
    if (disabled) {
      return;
    }
    if (nextOpen) {
      shouldFocusDayRef.current = true;
      setViewMonth(parseMonthAnchor(value));
      setFocusedIso(isValidIsoDate(value) ? value : todayIso);
    }
    setOpen(nextOpen);
  };

  const shiftMonth = (delta: number) => {
    setViewMonth((prev) => {
      const shifted = new Date(Date.UTC(prev.year, prev.month + delta, 1));
      return { year: shifted.getUTCFullYear(), month: shifted.getUTCMonth() };
    });
  };

  const moveFocusByDays = (deltaDays: number) => {
    const anchor = utcDateFromIso(focusTargetIso) ?? new Date(`${todayIso}T00:00:00.000Z`);
    const next = new Date(anchor.getTime() + deltaDays * DAY_MS);
    setFocusedIso(isoFromUtcDate(next));
    setViewMonth({ year: next.getUTCFullYear(), month: next.getUTCMonth() });
  };

  const shiftFocusedMonth = (deltaMonths: number) => {
    const anchor = utcDateFromIso(focusTargetIso) ?? new Date(`${todayIso}T00:00:00.000Z`);
    const targetYear = anchor.getUTCFullYear();
    const targetMonth = anchor.getUTCMonth() + deltaMonths;
    const monthStart = new Date(Date.UTC(targetYear, targetMonth, 1));
    const daysInMonth = new Date(
      Date.UTC(monthStart.getUTCFullYear(), monthStart.getUTCMonth() + 1, 0),
    ).getUTCDate();
    const day = Math.min(anchor.getUTCDate(), daysInMonth);
    const next = new Date(Date.UTC(monthStart.getUTCFullYear(), monthStart.getUTCMonth(), day));
    setFocusedIso(isoFromUtcDate(next));
    setViewMonth({ year: next.getUTCFullYear(), month: next.getUTCMonth() });
  };

  const handleGridKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    switch (event.key) {
      case "ArrowLeft":
        shouldFocusDayRef.current = true;
        moveFocusByDays(-1);
        break;
      case "ArrowRight":
        shouldFocusDayRef.current = true;
        moveFocusByDays(1);
        break;
      case "ArrowUp":
        shouldFocusDayRef.current = true;
        moveFocusByDays(-7);
        break;
      case "ArrowDown":
        shouldFocusDayRef.current = true;
        moveFocusByDays(7);
        break;
      case "Home": {
        shouldFocusDayRef.current = true;
        const anchor = utcDateFromIso(focusTargetIso);
        moveFocusByDays(anchor ? -anchor.getUTCDay() : 0);
        break;
      }
      case "End": {
        shouldFocusDayRef.current = true;
        const anchor = utcDateFromIso(focusTargetIso);
        moveFocusByDays(anchor ? 6 - anchor.getUTCDay() : 0);
        break;
      }
      case "PageUp":
        shouldFocusDayRef.current = true;
        shiftFocusedMonth(-1);
        break;
      case "PageDown":
        shouldFocusDayRef.current = true;
        shiftFocusedMonth(1);
        break;
      default:
        return;
    }
    event.preventDefault();
  };

  return (
    <PopoverPrimitive.Root open={open} onOpenChange={handleOpenChange}>
      <PopoverPrimitive.Anchor asChild>
        <div className={cn("inline-flex", containerClassName)}>
          <Input
            ref={ref}
            id={id}
            type="text"
            inputMode="numeric"
            mono
            inputSize={inputSize}
            aria-label={ariaLabel}
            aria-describedby={ariaDescribedBy}
            value={value}
            onChange={(event) => onValueChange(event.target.value)}
            placeholder={placeholder}
            disabled={disabled}
            invalid={invalid}
            containerClassName="w-full"
            trailingSlot={
              <span className="inline-flex items-center gap-0.5">
                {clearable && value.length > 0 && !disabled && (
                  <button
                    type="button"
                    aria-label={ariaLabel ? `Clear ${ariaLabel}` : "Clear date"}
                    onClick={() => onValueChange("")}
                    className="inline-flex h-5 w-5 cursor-pointer items-center justify-center rounded-xs text-ink-muted hover:bg-hover hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                  >
                    <X aria-hidden="true" className="h-3 w-3" />
                  </button>
                )}
                <PopoverPrimitive.Trigger asChild>
                  <button
                    type="button"
                    disabled={disabled}
                    aria-label={ariaLabel ? `Open calendar for ${ariaLabel}` : "Open calendar"}
                    className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-xs text-ink-muted transition-colors hover:bg-hover hover:text-accent disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                  >
                    <Calendar aria-hidden="true" className="h-3.5 w-3.5" />
                  </button>
                </PopoverPrimitive.Trigger>
              </span>
            }
          />
        </div>
      </PopoverPrimitive.Anchor>

      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          align="end"
          sideOffset={6}
          role="dialog"
          aria-label="Choose date"
          onEscapeKeyDown={(event) => event.stopPropagation()}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            dayRefs.current.get(focusTargetIso)?.focus();
          }}
          className={cn(
            "finnca-popover z-[var(--z-popover)] w-64 origin-[var(--radix-popover-content-transform-origin)] rounded-xs border border-hairline-strong bg-elevated p-2.5 text-ink shadow-popover outline-none",
          )}
        >
          <div className="mb-2 flex items-center justify-between gap-1">
            <button
              type="button"
              aria-label="Previous month"
              onClick={() => shiftMonth(-1)}
              className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-xs border border-hairline bg-canvas text-ink-secondary hover:border-hairline-strong hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              <ChevronLeft aria-hidden="true" className="h-3.5 w-3.5" />
            </button>
            <span aria-live="polite" className="font-mono text-xs font-medium text-ink">
              {MONTH_NAMES[viewMonth.month]} {viewMonth.year}
            </span>
            <button
              type="button"
              aria-label="Next month"
              onClick={() => shiftMonth(1)}
              className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-xs border border-hairline bg-canvas text-ink-secondary hover:border-hairline-strong hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              <ChevronRight aria-hidden="true" className="h-3.5 w-3.5" />
            </button>
          </div>

          <table
            aria-label="Calendar days"
            onKeyDown={handleGridKeyDown}
            className="w-full border-separate border-spacing-0.5"
          >
            <thead>
              <tr>
                {WEEKDAYS.map((dayLabel) => (
                  <th
                    key={dayLabel}
                    scope="col"
                    className="py-1 text-center font-mono font-normal text-caption uppercase text-ink-muted"
                  >
                    {dayLabel}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {Array.from({ length: 6 }, (_, weekIndex) =>
                days.slice(weekIndex * 7, weekIndex * 7 + 7),
              ).map((week) => (
                <tr key={week[0]?.iso}>
                  {week.map((cell) => {
                    const isSelected = cell.iso === value;
                    const isToday = cell.iso === todayIso;
                    return (
                      <td key={cell.iso} className="p-0 text-center">
                        <button
                          ref={(element) => {
                            if (element) {
                              dayRefs.current.set(cell.iso, element);
                            } else {
                              dayRefs.current.delete(cell.iso);
                            }
                          }}
                          type="button"
                          tabIndex={cell.iso === focusTargetIso ? 0 : -1}
                          aria-current={isToday ? "date" : undefined}
                          aria-pressed={isSelected}
                          onFocus={() => setFocusedIso(cell.iso)}
                          onClick={() => {
                            onValueChange(cell.iso);
                            setOpen(false);
                          }}
                          className={cn(
                            "flex h-7 w-full cursor-pointer items-center justify-center rounded-xs font-mono text-label tabular-nums transition-colors",
                            isSelected
                              ? "bg-accent font-semibold text-ink-inverse"
                              : cell.inMonth
                                ? "text-ink hover:bg-hover"
                                : "text-ink-muted hover:bg-hover/60",
                            isToday && !isSelected && "border border-accent/60 text-accent",
                          )}
                        >
                          {cell.day}
                        </button>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>

          <div className="mt-2 flex items-center justify-between border-t border-hairline pt-2">
            <button
              type="button"
              onClick={() => {
                onValueChange(todayIso);
                setOpen(false);
              }}
              className="cursor-pointer rounded-xs px-2 py-1 font-mono text-label font-medium text-accent hover:bg-accent-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              Today
            </button>
            {clearable && (
              <button
                type="button"
                onClick={() => {
                  onValueChange("");
                  setOpen(false);
                }}
                className="cursor-pointer rounded-xs px-2 py-1 font-mono text-label text-ink-muted hover:bg-hover hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                Clear
              </button>
            )}
          </div>
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}
