import { m } from "motion/react";
import { type ReactNode, useId } from "react";
import { cn } from "@/lib/cn";
import { FINNCA_SPRING_INDICATOR } from "@/lib/motion";

export interface SegmentedOption<T extends string> {
  value: T;
  label: ReactNode;
  disabled?: boolean;
}

export interface SegmentedControlProps<T extends string> {
  options: readonly SegmentedOption<T>[];
  value: T;
  onValueChange: (value: T) => void;
  ariaLabel?: string;
  size?: "xs" | "sm";
  className?: string;
}

export function SegmentedControl<T extends string>({
  options,
  value,
  onValueChange,
  ariaLabel,
  size = "sm",
  className,
}: SegmentedControlProps<T>) {
  const indicatorId = useId();

  return (
    <fieldset
      aria-label={ariaLabel}
      className={cn(
        "m-0 inline-flex min-w-0 flex-wrap items-center gap-0.5 rounded-xs border border-hairline bg-canvas p-0.5",
        className,
      )}
    >
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            disabled={option.disabled}
            aria-pressed={active}
            onClick={() => onValueChange(option.value)}
            className={cn(
              "relative inline-flex items-center justify-center gap-1.5 rounded-xs font-medium whitespace-nowrap select-none transition-colors duration-fast cursor-pointer",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent",
              "disabled:pointer-events-none disabled:opacity-45",
              size === "xs" ? "h-5 px-2 text-label" : "h-6 px-2.5 text-label",
              active ? "text-ink" : "text-ink-muted hover:text-ink",
            )}
          >
            {active && (
              <m.span
                layoutId={indicatorId}
                transition={FINNCA_SPRING_INDICATOR}
                aria-hidden="true"
                className="absolute inset-0 rounded-xs bg-elevated shadow-[inset_0_0_0_1px_var(--color-hairline-strong)]"
              />
            )}
            <span className="relative z-[1] inline-flex items-center gap-1.5">{option.label}</span>
          </button>
        );
      })}
    </fieldset>
  );
}
