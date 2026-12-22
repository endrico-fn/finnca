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
  vaultSelector?: ReactNode;
  specs: readonly AuthSpecRow[];
  asideFooter?: ReactNode;
  children: ReactNode;
  className?: string;
}

export function AuthSplitLayout({
  eyebrow,
  subtitle = "Double-entry accounting workbench",
  statusBlock,
  vaultSelector,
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
      <aside className="hidden min-h-0 flex-col justify-between overflow-y-auto border-r border-hairline bg-surface p-7 md:col-start-1 md:row-start-1 md:flex lg:p-8">
        <div className="space-y-6">
          <div className="space-y-4">
            <p className="font-mono text-caption font-medium uppercase tracking-[0.14em] text-accent">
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

          {vaultSelector && <div>{vaultSelector}</div>}

          <dl className="divide-y divide-hairline border-y border-hairline">
            {specs.map((spec) => (
              <div
                key={spec.label}
                className="flex items-baseline justify-between gap-3 py-2 font-mono text-label"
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
        <div className="mx-auto my-auto w-full max-w-[540px]">
          {statusBlock && <div className="mb-4 md:hidden">{statusBlock}</div>}
          {children}
        </div>
      </section>

      {asideFooter && (
        <div className="shrink-0 border-t border-hairline bg-surface px-6 py-3.5 md:col-start-1 md:row-start-2 md:border-r md:border-r-hairline md:px-7 md:py-4 lg:px-8">
          {asideFooter}
        </div>
      )}
    </div>
  );
}
