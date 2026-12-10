import { Slot } from "@radix-ui/react-slot";
import { Loader2 } from "lucide-react";
import type { ButtonHTMLAttributes, ReactNode, Ref } from "react";
import { cn } from "@/lib/cn";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger" | "icon";
export type ButtonSize = "xs" | "sm" | "md";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  asChild?: boolean;
  leftIcon?: ReactNode;
  rightIcon?: ReactNode;
  ref?: Ref<HTMLButtonElement>;
}

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary:
    "bg-accent text-ink-inverse border-accent hover:bg-accent-hover hover:border-accent-hover active:bg-accent-hover",
  secondary:
    "bg-elevated text-ink border-hairline-strong hover:bg-hover hover:border-ink-subtle active:bg-active",
  ghost:
    "bg-transparent text-ink-secondary border-transparent hover:bg-hover hover:text-ink active:bg-active",
  danger:
    "bg-negative-subtle text-negative border-negative-border hover:bg-negative/20 active:bg-negative/25",
  icon: "bg-transparent text-ink-muted border-transparent hover:bg-hover hover:text-ink hover:border-hairline active:bg-active",
};

const SIZE_CLASSES: Record<ButtonSize, string> = {
  xs: "h-6 px-2 text-[11px]",
  sm: "h-7 px-2.5 text-xs",
  md: "h-8 px-3 text-[13px]",
};

const ICON_SIZE_CLASSES: Record<ButtonSize, string> = {
  xs: "h-6 w-6 p-0 text-xs",
  sm: "h-7 w-7 p-0 text-xs",
  md: "h-8 w-8 p-0 text-sm",
};

/**
 * Utilitarian action button with crisp 1px borders and optional loading state.
 */
export function Button({
  variant = "secondary",
  size = "md",
  loading = false,
  asChild = false,
  leftIcon,
  rightIcon,
  disabled,
  className,
  type = "button",
  children,
  ref,
  ...props
}: ButtonProps) {
  const isDisabled = Boolean(disabled || loading);
  const sizeClass = variant === "icon" ? ICON_SIZE_CLASSES[size] : SIZE_CLASSES[size];
  const spinnerSize = size === "xs" ? "h-3 w-3" : "h-3.5 w-3.5";

  const sharedClassName = cn(
    "inline-flex items-center justify-center gap-1.5 rounded-sm border font-medium whitespace-nowrap select-none transition-colors duration-100 cursor-pointer",
    "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent focus-visible:ring-offset-1 focus-visible:ring-offset-canvas",
    "disabled:cursor-not-allowed disabled:opacity-45",
    VARIANT_CLASSES[variant],
    sizeClass,
    className,
  );

  if (asChild) {
    return (
      <Slot ref={ref} className={sharedClassName} aria-busy={loading || undefined} {...props}>
        {children}
      </Slot>
    );
  }

  return (
    <button
      ref={ref}
      type={type}
      disabled={isDisabled}
      aria-busy={loading || undefined}
      className={sharedClassName}
      {...props}
    >
      {loading ? (
        <Loader2 aria-hidden="true" className={cn("shrink-0 animate-spin", spinnerSize)} />
      ) : (
        leftIcon && (
          <span aria-hidden="true" className="inline-flex shrink-0 items-center">
            {leftIcon}
          </span>
        )
      )}
      {children}
      {!loading && rightIcon && (
        <span aria-hidden="true" className="inline-flex shrink-0 items-center">
          {rightIcon}
        </span>
      )}
    </button>
  );
}
