import type { HTMLAttributes } from "react";
import { cn } from "@/lib/cn";

export interface PageFrameProps extends HTMLAttributes<HTMLDivElement> {}

/**
 * Full-viewport workbench frame enforcing pinned headers/toolbars with
 * isolated inner scroll regions.
 */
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
}

/**
 * Pinned top header strip anchored above page toolbars and scroll bodies.
 */
export function PageHeader({
  maxWidthClassName = "max-w-7xl",
  innerClassName,
  className,
  children,
  ...props
}: PageHeaderProps) {
  return (
    <header
      className={cn("shrink-0 border-b border-hairline bg-canvas px-6 py-2.5", className)}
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

/**
 * Optional pinned secondary control bar for filters, tab strips, or period pickers.
 */
export function PageToolbar({
  maxWidthClassName = "max-w-7xl",
  innerClassName,
  className,
  children,
  ...props
}: PageToolbarProps) {
  return (
    <div
      className={cn("shrink-0 border-b border-hairline bg-surface/40 px-6 py-2.5", className)}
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

/**
 * Main workbench body region supporting either full-viewport non-scrolling
 * containers (`scroll="none"`) for virtualized tables or inner-scrolling panels
 * (`scroll="panel"`) for analytical and form views.
 */
export function PageBody({
  scroll = "panel",
  maxWidthClassName = "max-w-7xl",
  innerClassName,
  className,
  children,
  ...props
}: PageBodyProps) {
  if (scroll === "none") {
    return (
      <div
        className={cn("flex min-h-0 flex-1 flex-col overflow-hidden px-6 py-4", className)}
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
    <div className={cn("min-h-0 flex-1 overflow-y-auto px-6 py-5", className)} {...props}>
      <div className={cn("mx-auto w-full", maxWidthClassName, innerClassName)}>{children}</div>
    </div>
  );
}
