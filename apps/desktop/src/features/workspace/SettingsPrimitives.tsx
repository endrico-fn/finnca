import { Save } from "lucide-react";
import type { ReactNode } from "react";
import { AlertBanner, Button } from "@/components/ui";
import { cn } from "@/lib/cn";

export interface SettingRowProps {
  label: string;
  description: string;
  htmlFor?: string;
  children: ReactNode;
}

export function SettingRow({ label, description, htmlFor, children }: SettingRowProps) {
  return (
    <div className="grid grid-cols-1 items-start gap-3 py-3.5 first:pt-0 last:pb-0 md:grid-cols-[minmax(0,1fr)_280px]">
      <div className="min-w-0">
        {htmlFor ? (
          <label htmlFor={htmlFor} className="block text-label font-medium text-ink">
            {label}
          </label>
        ) : (
          <div className="text-label font-medium text-ink">{label}</div>
        )}
        <p className="mt-0.5 text-label leading-relaxed text-ink-muted">{description}</p>
      </div>
      <div className="flex flex-col items-stretch justify-center">{children}</div>
    </div>
  );
}

export interface SegmentedRadioOption<T extends string> {
  value: T;
  label: string;
  hint?: string;
}

export interface SegmentedRadioGroupProps<T extends string> {
  ariaLabel: string;
  value: T;
  options: readonly SegmentedRadioOption<T>[];
  onChange: (value: T) => void;
  disabled?: boolean;
}

export function SegmentedRadioGroup<T extends string>({
  ariaLabel,
  value,
  options,
  onChange,
  disabled = false,
}: SegmentedRadioGroupProps<T>) {
  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      className={cn("grid gap-1.5", options.length === 3 ? "grid-cols-3" : "grid-cols-2")}
    >
      {options.map((option) => {
        const checked = option.value === value;
        return (
          <label
            key={option.value}
            className={cn(
              "flex cursor-pointer flex-col items-start rounded-xs border px-2.5 py-2 text-left transition-colors duration-fast has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-accent",
              checked
                ? "border-accent bg-accent-subtle text-ink"
                : "border-hairline-strong bg-canvas text-ink-secondary hover:border-ink-subtle hover:bg-hover hover:text-ink",
              disabled && "pointer-events-none opacity-50",
            )}
          >
            <input
              type="radio"
              name={ariaLabel}
              value={option.value}
              checked={checked}
              disabled={disabled}
              onChange={() => onChange(option.value)}
              className="sr-only"
            />
            <span className="text-label font-medium">{option.label}</span>
            {option.hint && (
              <span className="mt-0.5 text-caption leading-snug text-ink-muted">{option.hint}</span>
            )}
          </label>
        );
      })}
    </div>
  );
}

export interface SettingsSaveBarProps {
  isDirty: boolean;
  isSaving: boolean;
  error: string | null;
  dirtySummary?: string;
}

export function SettingsSaveBar({ isDirty, isSaving, error, dirtySummary }: SettingsSaveBarProps) {
  return (
    <div className="space-y-[var(--space-field-gap)]">
      {error && (
        <AlertBanner tone="negative" className="px-3 py-2">
          {error}
        </AlertBanner>
      )}

      <div className="flex items-center justify-between gap-3 rounded-xs border border-hairline bg-surface px-[var(--space-cell-x)] py-[var(--space-cell-y)]">
        <span className="font-mono text-label text-ink-muted">
          {dirtySummary ??
            (isDirty ? "Unsaved configuration changes pending" : "All vault settings synced")}
        </span>
        <Button
          type="submit"
          variant="primary"
          size="sm"
          disabled={!isDirty}
          loading={isSaving}
          leftIcon={<Save className="h-3.5 w-3.5" />}
        >
          Save Settings
        </Button>
      </div>
    </div>
  );
}
