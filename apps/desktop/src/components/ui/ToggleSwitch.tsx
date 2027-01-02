import { cn } from "@/lib/cn";

export interface ToggleSwitchProps {
  id: string;
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  onLabel?: string;
  offLabel?: string;
  className?: string;
}

export function ToggleSwitch({
  id,
  label,
  checked,
  onChange,
  disabled = false,
  onLabel = "Enabled",
  offLabel = "Disabled",
  className,
}: ToggleSwitchProps) {
  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        "flex h-8 w-full items-center justify-between rounded-xs border px-2.5 text-xs transition-colors duration-fast cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent",
        checked
          ? "border-accent-border bg-accent-subtle text-ink"
          : "border-hairline-strong bg-canvas text-ink-muted hover:border-ink-subtle hover:text-ink",
        disabled && "pointer-events-none opacity-50",
        className,
      )}
    >
      <span className="font-mono text-label font-medium uppercase">
        {checked ? onLabel : offLabel}
      </span>
      <span
        aria-hidden="true"
        className={cn(
          "relative inline-flex h-4 w-7 shrink-0 items-center rounded-full border transition-colors",
          checked ? "border-accent bg-accent" : "border-hairline-strong bg-surface",
        )}
      >
        <span
          className={cn(
            "inline-block h-2.5 w-2.5 rounded-full transition-transform duration-fast ease-move",
            checked ? "translate-x-3.5 bg-ink-inverse" : "translate-x-0.5 bg-ink-muted",
          )}
        />
      </span>
    </button>
  );
}
