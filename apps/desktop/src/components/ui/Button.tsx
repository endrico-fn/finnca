import { cva, type VariantProps } from "class-variance-authority";
import { Loader2 } from "lucide-react";
import type { ButtonHTMLAttributes, ReactNode, Ref } from "react";
import { cn } from "@/lib/cn";

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-1.5 rounded-xs border font-medium whitespace-nowrap select-none transition-[color,background-color,border-color,transform] duration-fast ease-enter active:enabled:scale-[0.985] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-1 focus-visible:ring-offset-canvas disabled:cursor-not-allowed disabled:opacity-45",
  {
    variants: {
      variant: {
        primary:
          "bg-accent text-ink-inverse border-accent hover:bg-accent-hover hover:border-accent-hover active:bg-accent-hover",
        secondary:
          "bg-elevated text-ink border-hairline-strong hover:bg-hover hover:border-ink-subtle active:bg-active",
        ghost:
          "bg-transparent text-ink-secondary border-transparent hover:bg-hover hover:text-ink active:bg-active",
        danger:
          "bg-negative-subtle text-negative border-negative-border hover:bg-negative/20 active:bg-negative/25",
        icon: "bg-transparent text-ink-muted border-transparent hover:bg-hover hover:text-ink hover:border-hairline active:bg-active",
      },
      size: {
        xs: "h-6 px-2 text-label",
        sm: "h-7 px-2.5 text-label",
        md: "h-8 px-3 text-body",
      },
      iconOnly: {
        true: "p-0",
        false: "",
      },
    },
    compoundVariants: [
      { iconOnly: true, size: "xs", className: "h-6 w-6 text-label" },
      { iconOnly: true, size: "sm", className: "h-7 w-7 text-label" },
      { iconOnly: true, size: "md", className: "h-8 w-8 text-body" },
    ],
    defaultVariants: {
      variant: "secondary",
      size: "md",
      iconOnly: false,
    },
  },
);

export type ButtonVariant = NonNullable<VariantProps<typeof buttonVariants>["variant"]>;
export type ButtonSize = NonNullable<VariantProps<typeof buttonVariants>["size"]>;

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  leftIcon?: ReactNode;
  rightIcon?: ReactNode;
  ref?: Ref<HTMLButtonElement>;
}

export function Button({
  variant = "secondary",
  size = "md",
  loading = false,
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
  const spinnerSize = size === "xs" ? "h-3 w-3" : "h-3.5 w-3.5";
  const sharedClassName = cn(
    buttonVariants({ variant, size, iconOnly: variant === "icon" }),
    className,
  );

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
