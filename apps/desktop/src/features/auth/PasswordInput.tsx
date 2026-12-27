import { Eye, EyeOff } from "lucide-react";
import { type KeyboardEvent, useState } from "react";
import { Input, type InputProps } from "@/components/ui";
import { cn } from "@/lib/cn";
import { evaluatePasswordStrength, type PasswordStrengthScore } from "./passwordStrength";

export type PasswordInputProps = Omit<InputProps, "type" | "trailingSlot">;

export function PasswordInput({
  ref,
  autoComplete = "current-password",
  onKeyDown,
  onKeyUp,
  onBlur,
  ...props
}: PasswordInputProps) {
  const [visible, setVisible] = useState(false);
  const [capsLockOn, setCapsLockOn] = useState(false);

  const syncCapsLock = (event: KeyboardEvent<HTMLInputElement>) => {
    if (typeof event.getModifierState === "function") {
      setCapsLockOn(event.getModifierState("CapsLock"));
    }
  };

  return (
    <Input
      ref={ref}
      type={visible ? "text" : "password"}
      autoComplete={autoComplete}
      spellCheck={false}
      onKeyDown={(event) => {
        syncCapsLock(event);
        onKeyDown?.(event);
      }}
      onKeyUp={(event) => {
        syncCapsLock(event);
        onKeyUp?.(event);
      }}
      onBlur={(event) => {
        setCapsLockOn(false);
        onBlur?.(event);
      }}
      trailingSlot={
        <span className="inline-flex items-center gap-1">
          {capsLockOn && (
            <span
              role="status"
              aria-live="polite"
              className="font-mono text-caption font-medium uppercase tracking-wider text-warning"
            >
              Caps Lock
            </span>
          )}
          <button
            type="button"
            aria-label={visible ? "Hide password" : "Show password"}
            aria-pressed={visible}
            onClick={() => setVisible((prev) => !prev)}
            className="inline-flex h-6 w-6 items-center justify-center rounded-xs text-ink-muted transition-colors hover:bg-hover hover:text-ink cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            {visible ? (
              <EyeOff aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={1.5} />
            ) : (
              <Eye aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={1.5} />
            )}
          </button>
        </span>
      }
      {...props}
    />
  );
}

const STRENGTH_BAR_TONES: Record<PasswordStrengthScore, string> = {
  0: "bg-hairline-strong",
  1: "bg-negative",
  2: "bg-warning",
  3: "bg-accent",
  4: "bg-accent",
};

const STRENGTH_TEXT_TONES: Record<PasswordStrengthScore, string> = {
  0: "text-ink-muted",
  1: "text-negative",
  2: "text-warning",
  3: "text-accent",
  4: "text-accent",
};

export interface PasswordStrengthMeterProps {
  password: string;
  className?: string;
}

export function PasswordStrengthMeter({ password, className }: PasswordStrengthMeterProps) {
  const strength = evaluatePasswordStrength(password);

  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <div
        role="progressbar"
        aria-label="Password strength"
        aria-valuemin={0}
        aria-valuemax={4}
        aria-valuenow={strength.score}
        aria-valuetext={strength.label}
        className="flex items-center gap-1"
      >
        {[1, 2, 3, 4].map((segment) => {
          const active = strength.score >= segment;
          return (
            <span
              key={segment}
              aria-hidden="true"
              className={cn(
                "h-1 flex-1 rounded-xs transition-colors duration-base",
                active ? STRENGTH_BAR_TONES[strength.score] : "bg-hairline-strong",
              )}
            />
          );
        })}
      </div>

      <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 text-label">
        <span
          role="status"
          aria-live="polite"
          className={cn("font-mono font-medium", STRENGTH_TEXT_TONES[strength.score])}
        >
          {strength.label}
        </span>
        {strength.hints.length > 0 && (
          <span className="text-label leading-snug text-ink-muted">
            {strength.hints.join(" · ")}
          </span>
        )}
      </div>
    </div>
  );
}
