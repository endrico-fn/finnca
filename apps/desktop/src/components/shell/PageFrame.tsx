import type { HTMLAttributes } from "react";
import { cn } from "@/lib/cn";

export interface PageFrameProps extends HTMLAttributes<HTMLDivElement> {}

export function PageFrame({ className, ...props }: PageFrameProps) {
  return (
    <div
      className={cn("flex h-full min-h-0 w-full flex-col overflow-hidden bg-canvas", className)}
      {...props}
    />
  );
}

export interface PageHeaderProps extends HTMLAttributes<HTMLElement> {
  maxWidthClassName?: string;
  innerClassName?: string;
  bordered?: boolean;
}

export function PageHeader({
  maxWidthClassName = "w-full",
  innerClassName,
  bordered = false,
  className,
  children,
  ...props
}: PageHeaderProps) {
  return (
    <header
      className={cn(
        "shrink-0 bg-canvas px-[var(--space-page-x)] pt-[var(--space-header-top)] pb-[var(--space-header-bottom)]",
        bordered && "border-b border-hairline",
        className,
      )}
      {...props}
    >
      <div
        className={cn(
          "mx-auto flex w-full flex-wrap items-center justify-between gap-3",
          maxWidthClassName,
          innerClassName,
        )}
      >
        {children}
      </div>
    </header>
  );
}

export interface PageToolbarProps extends HTMLAttributes<HTMLDivElement> {
  maxWidthClassName?: string;
  innerClassName?: string;
}

export function PageToolbar({
  maxWidthClassName = "w-full",
  innerClassName,
  className,
  children,
  ...props
}: PageToolbarProps) {
  return (
    <div
      className={cn(
        "shrink-0 bg-canvas px-[var(--space-page-x)] pt-0 pb-[var(--space-toolbar-bottom)]",
        className,
      )}
      {...props}
    >
      <div className={cn("mx-auto w-full", maxWidthClassName, innerClassName)}>{children}</div>
    </div>
  );
}

export type PageBodyScrollMode = "none" | "panel";

export interface PageBodyProps extends HTMLAttributes<HTMLDivElement> {
  scroll?: PageBodyScrollMode;
  maxWidthClassName?: string;
  innerClassName?: string;
}

export function PageBody({
  scroll = "panel",
  maxWidthClassName = "w-full",
  innerClassName,
  className,
  children,
  ...props
}: PageBodyProps) {
  if (scroll === "none") {
    return (
      <div
        className={cn(
          "flex min-h-0 flex-1 flex-col overflow-hidden px-[var(--space-page-x)] pt-0 pb-[var(--space-page-y)]",
          className,
        )}
        {...props}
      >
        <div
          className={cn(
            "mx-auto flex min-h-0 w-full flex-1 flex-col",
            maxWidthClassName,
            innerClassName,
          )}
        >
          {children}
        </div>
      </div>
    );
  }

  return (
    <div
      className={cn(
        "min-h-0 flex-1 overflow-y-auto px-[var(--space-page-x)] pt-0 pb-[var(--space-page-y)]",
        className,
      )}
      {...props}
    >
      <div className={cn("mx-auto w-full", maxWidthClassName, innerClassName)}>{children}</div>
    </div>
  );
}
