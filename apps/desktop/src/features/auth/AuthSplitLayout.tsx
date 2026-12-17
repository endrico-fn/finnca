import type { ReactNode } from "react";
import { BrandMark } from "@/components/shell/BrandMark";
import { cn } from "@/lib/cn";

export interface AuthSpecRow {
  label: string;
  value: string;
  accent?: boolean;
}

export interface AuthSplitLayoutProps {
  eyebrow: string;
  subtitle?: string;
  statusBlock?: ReactNode;
  specs: readonly AuthSpecRow[];
  asideFooter?: ReactNode;
  children: ReactNode;
  className?: string;
}

/**
 * Asymmetric obsidian split-pane layout for unauthenticated vault registration
 * and unlock flows. Uses `my-auto` inside the scrollable right action pane so
 * content centers cleanly without ever clipping top controls on compact viewports,
 * and positions the single footer slot in the left rail on desktop or bottom bar
 * on narrow viewports without duplicating interactive DOM nodes.
 */
export function AuthSplitLayout({
  eyebrow,
  subtitle = "Double-entry accounting workbench",
  statusBlock,
  specs,
  asideFooter,
  children,
  className,
}: AuthSplitLayoutProps) {
  return (
    <div
      className={cn(
        "grid h-full min-h-0 flex-1 grid-cols-1 grid-rows-[1fr_auto] overflow-hidden bg-canvas md:grid-cols-[340px_1fr] lg:grid-cols-[380px_1fr]",
        className,
      )}
    >
      <aside className="relative hidden min-h-0 flex-col justify-between overflow-y-auto border-r border-hairline bg-surface p-7 md:col-start-1 md:row-start-1 md:flex lg:p-8">
        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-3 left-3 h-2.5 w-2.5 border-t border-l border-hairline-strong"
        />
        {!asideFooter && (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute right-3 bottom-3 h-2.5 w-2.5 border-r border-b border-hairline-strong"
          />
        )}

        <div className="space-y-6">
          <div className="space-y-4">
            <p className="font-mono text-[10px] font-medium uppercase tracking-[0.14em] text-accent">
              {eyebrow}
            </p>

            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xs border border-hairline-strong bg-canvas">
                <BrandMark size={24} />
              </div>
              <div className="min-w-0">
                <p className="text-lg font-semibold leading-tight tracking-tight text-ink">
                  Finnca
                </p>
                <p className="mt-1 text-xs leading-snug text-ink-muted">{subtitle}</p>
              </div>
            </div>
          </div>

          {statusBlock && <div>{statusBlock}</div>}

          <dl className="divide-y divide-hairline border-y border-hairline">
            {specs.map((spec) => (
              <div
                key={spec.label}
                className="flex items-baseline justify-between gap-3 py-2 font-mono text-[11px]"
              >
                <dt className="shrink-0 uppercase tracking-[0.08em] text-ink-muted">
                  {spec.label}
                </dt>
                <dd
                  className={cn(
                    "truncate text-right tabular-nums",
                    spec.accent ? "text-accent" : "text-ink-secondary",
                  )}
                >
                  {spec.value}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      </aside>

      <section className="flex min-h-0 flex-col overflow-y-auto bg-canvas px-6 py-6 md:col-start-2 md:row-span-2 md:row-start-1 md:px-10 lg:px-14">
        <div className="mx-auto my-auto w-full max-w-[540px]">{children}</div>
      </section>

      {asideFooter && (
        <div className="relative shrink-0 border-t border-hairline bg-surface px-6 py-3.5 md:col-start-1 md:row-start-2 md:border-r md:border-r-hairline md:px-7 md:py-4 lg:px-8">
          <span
            aria-hidden="true"
            className="pointer-events-none absolute right-3 bottom-3 hidden h-2.5 w-2.5 border-r border-b border-hairline-strong md:block"
          />
          {asideFooter}
        </div>
      )}
    </div>
  );
}
