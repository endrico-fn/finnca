import * as PopoverPrimitive from "@radix-ui/react-popover";
import { Calendar, ChevronLeft, ChevronRight, X } from "lucide-react";
import { type Ref, useMemo, useState } from "react";
import { cn } from "@/lib/cn";
import { getTodayIsoDate, isValidIsoDate } from "@/lib/dates";
import { Input } from "./Input";

export interface DateInputProps {
  id?: string;
  ariaLabel?: string;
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

function parseMonthAnchor(isoDate: string): { year: number; month: number } {
  const valid = isValidIsoDate(isoDate) ? isoDate : getTodayIsoDate();
  return {
    year: Number(valid.slice(0, 4)),
    month: Number(valid.slice(5, 7)) - 1,
  };
}

function buildCalendarDays(
  year: number,
  month: number,
): Array<{ iso: string; day: number; inMonth: boolean }> {
  const firstWeekday = new Date(Date.UTC(year, month, 1)).getUTCDay();
  const gridStartUtc = Date.UTC(year, month, 1 - firstWeekday);
  const cells: Array<{ iso: string; day: number; inMonth: boolean }> = [];
  for (let i = 0; i < 42; i += 1) {
    const dt = new Date(gridStartUtc + i * 86_400_000);
    cells.push({
      iso: dt.toISOString().slice(0, 10),
      day: dt.getUTCDate(),
      inMonth: dt.getUTCFullYear() === year && dt.getUTCMonth() === month,
    });
  }
  return cells;
}

export function DateInput({
  id,
  ariaLabel,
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
  const todayIso = getTodayIsoDate();

  const days = useMemo(
    () => buildCalendarDays(viewMonth.year, viewMonth.month),
    [viewMonth.year, viewMonth.month],
  );

  const handleOpenChange = (nextOpen: boolean) => {
    if (disabled) {
      return;
    }
    if (nextOpen) {
      setViewMonth(parseMonthAnchor(value));
    }
    setOpen(nextOpen);
  };

  const shiftMonth = (delta: number) => {
    setViewMonth((prev) => {
      const shifted = new Date(Date.UTC(prev.year, prev.month + delta, 1));
      return { year: shifted.getUTCFullYear(), month: shifted.getUTCMonth() };
    });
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
                    tabIndex={-1}
                    aria-label={ariaLabel ? `Clear ${ariaLabel}` : "Clear date"}
                    onClick={() => onValueChange("")}
                    className="inline-flex h-4 w-4 cursor-pointer items-center justify-center rounded-xs text-ink-muted hover:text-ink"
                  >
                    <X aria-hidden="true" className="h-3 w-3" />
                  </button>
                )}
                <PopoverPrimitive.Trigger asChild>
                  <button
                    type="button"
                    tabIndex={-1}
                    disabled={disabled}
                    aria-label={ariaLabel ? `Open calendar for ${ariaLabel}` : "Open calendar"}
                    className="inline-flex h-5 w-5 cursor-pointer items-center justify-center rounded-xs text-ink-muted transition-colors hover:bg-hover hover:text-accent disabled:cursor-not-allowed disabled:opacity-50"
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
          className={cn(
            "finnca-popover z-50 w-64 rounded-sm border border-hairline-strong bg-elevated p-2.5 text-ink shadow-xl outline-none",
          )}
        >
          <div className="mb-2 flex items-center justify-between gap-1">
            <button
              type="button"
              aria-label="Previous month"
              onClick={() => shiftMonth(-1)}
              className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-xs border border-hairline bg-canvas text-ink-secondary hover:border-hairline-strong hover:text-ink"
            >
              <ChevronLeft aria-hidden="true" className="h-3.5 w-3.5" />
            </button>
            <span className="font-mono text-xs font-medium text-ink">
              {MONTH_NAMES[viewMonth.month]} {viewMonth.year}
            </span>
            <button
              type="button"
              aria-label="Next month"
              onClick={() => shiftMonth(1)}
              className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-xs border border-hairline bg-canvas text-ink-secondary hover:border-hairline-strong hover:text-ink"
            >
              <ChevronRight aria-hidden="true" className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="mb-1 grid grid-cols-7 gap-0.5 text-center font-mono text-[10px] uppercase text-ink-muted">
            {WEEKDAYS.map((dayLabel) => (
              <span key={dayLabel} className="py-1">
                {dayLabel}
              </span>
            ))}
          </div>

          <div className="grid grid-cols-7 gap-0.5">
            {days.map((cell) => {
              const isSelected = cell.iso === value;
              const isToday = cell.iso === todayIso;
              return (
                <button
                  key={cell.iso}
                  type="button"
                  onClick={() => {
                    onValueChange(cell.iso);
                    setOpen(false);
                  }}
                  className={cn(
                    "flex h-7 cursor-pointer items-center justify-center rounded-xs font-mono text-[11px] tabular-nums transition-colors",
                    isSelected
                      ? "bg-accent font-semibold text-ink-inverse"
                      : cell.inMonth
                        ? "text-ink hover:bg-hover"
                        : "text-ink-subtle hover:bg-hover/60",
                    isToday && !isSelected && "border border-accent/60 text-accent",
                  )}
                >
                  {cell.day}
                </button>
              );
            })}
          </div>

          <div className="mt-2 flex items-center justify-between border-t border-hairline pt-2">
            <button
              type="button"
              onClick={() => {
                onValueChange(todayIso);
                setOpen(false);
              }}
              className="cursor-pointer rounded-xs px-2 py-1 font-mono text-[11px] font-medium text-accent hover:bg-accent-subtle"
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
                className="cursor-pointer rounded-xs px-2 py-1 font-mono text-[11px] text-ink-muted hover:bg-hover hover:text-ink"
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
