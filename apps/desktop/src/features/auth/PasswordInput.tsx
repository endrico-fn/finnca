import { Eye, EyeOff } from "lucide-react";
import { useState } from "react";
import { Input, type InputProps } from "@/components/ui";
import { cn } from "@/lib/cn";
import { evaluatePasswordStrength, type PasswordStrengthScore } from "./passwordStrength";

export type PasswordInputProps = Omit<InputProps, "type" | "trailingSlot">;

/**
 * Masked passphrase input with an inline reveal/hide toggle button.
 */
export function PasswordInput({ ref, ...props }: PasswordInputProps) {
  const [visible, setVisible] = useState(false);

  return (
    <Input
      ref={ref}
      type={visible ? "text" : "password"}
      autoComplete="off"
      spellCheck={false}
      trailingSlot={
        <button
          type="button"
          aria-label={visible ? "Hide password" : "Show password"}
          aria-pressed={visible}
          onClick={() => setVisible((prev) => !prev)}
          className="inline-flex h-5 w-5 items-center justify-center rounded-xs text-ink-muted transition-colors hover:bg-hover hover:text-ink cursor-pointer"
        >
          {visible ? (
            <EyeOff aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={1.5} />
          ) : (
            <Eye aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={1.5} />
          )}
        </button>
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

/**
 * Segmented four-bar passphrase strength meter rendered strictly with centered semantic tokens.
 */
export function PasswordStrengthMeter({ password, className }: PasswordStrengthMeterProps) {
  const strength = evaluatePasswordStrength(password);

  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <div className="flex items-center gap-1" aria-hidden="true">
        {[1, 2, 3, 4].map((segment) => {
          const active = strength.score >= segment;
          return (
            <span
              key={segment}
              className={cn(
                "h-1 flex-1 rounded-xs transition-colors duration-150",
                active ? STRENGTH_BAR_TONES[strength.score] : "bg-hairline-strong",
              )}
            />
          );
        })}
      </div>

      <div className="flex items-center justify-between gap-2 text-[11px]">
        <span className={cn("font-mono font-medium", STRENGTH_TEXT_TONES[strength.score])}>
          {strength.label}
        </span>
        {strength.hints[0] && <span className="truncate text-ink-muted">{strength.hints[0]}</span>}
      </div>
    </div>
  );
}
