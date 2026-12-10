import type {
  HTMLAttributes,
  InputHTMLAttributes,
  LabelHTMLAttributes,
  ReactNode,
  Ref,
} from "react";
import { cn } from "@/lib/cn";

export interface InputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "size"> {
  leadingSlot?: ReactNode;
  trailingSlot?: ReactNode;
  mono?: boolean;
  invalid?: boolean;
  inputSize?: "sm" | "md";
  containerClassName?: string;
  ref?: Ref<HTMLInputElement>;
}

/**
 * Utilitarian 1px-bordered text input with cyan-green focus border and optional slots.
 */
export function Input({
  leadingSlot,
  trailingSlot,
  mono = false,
  invalid = false,
  inputSize = "md",
  disabled,
  className,
  containerClassName,
  ref,
  ...props
}: InputProps) {
  return (
    <div
      className={cn(
        "flex items-center gap-2 rounded-sm border bg-canvas transition-colors duration-100",
        invalid
          ? "border-negative focus-within:border-negative"
          : "border-hairline-strong focus-within:border-accent",
        disabled && "cursor-not-allowed bg-surface opacity-50",
        inputSize === "sm" ? "h-7 px-2 text-xs" : "h-8 px-2.5 text-[13px]",
        containerClassName,
      )}
    >
      {leadingSlot && (
        <span className="inline-flex shrink-0 items-center text-ink-muted">{leadingSlot}</span>
      )}
      <input
        ref={ref}
        disabled={disabled}
        aria-invalid={invalid || undefined}
        className={cn(
          "w-full min-w-0 bg-transparent text-ink placeholder:text-ink-subtle focus:outline-none disabled:cursor-not-allowed",
          mono && "font-mono tabular-nums",
          className,
        )}
        {...props}
      />
      {trailingSlot && (
        <span className="inline-flex shrink-0 items-center text-ink-muted">{trailingSlot}</span>
      )}
    </div>
  );
}

export interface FieldLabelProps extends LabelHTMLAttributes<HTMLLabelElement> {
  required?: boolean;
  hint?: ReactNode;
  ref?: Ref<HTMLLabelElement>;
}

/**
 * Form field label with optional required marker and right-aligned hint.
 */
export function FieldLabel({
  htmlFor,
  required = false,
  hint,
  className,
  children,
  ref,
  ...props
}: FieldLabelProps) {
  return (
    <label
      ref={ref}
      htmlFor={htmlFor}
      className={cn(
        "flex items-center justify-between gap-2 text-xs font-medium text-ink-secondary select-none",
        className,
      )}
      {...props}
    >
      <span className="inline-flex items-center gap-1">
        {children}
        {required && (
          <span aria-hidden="true" className="text-accent">
            *
          </span>
        )}
      </span>
      {hint !== undefined && (
        <span className="font-mono text-[11px] font-normal text-ink-muted">{hint}</span>
      )}
    </label>
  );
}

export interface FieldErrorProps extends HTMLAttributes<HTMLParagraphElement> {
  ref?: Ref<HTMLParagraphElement>;
}

/**
 * Inline validation error line rendered below a form control.
 */
export function FieldError({ className, children, ref, ...props }: FieldErrorProps) {
  if (!children) {
    return null;
  }

  return (
    <p
      ref={ref}
      role="alert"
      className={cn("text-[11px] font-medium leading-snug text-negative", className)}
      {...props}
    >
      {children}
    </p>
  );
}
