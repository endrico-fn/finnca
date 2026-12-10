import { AlertTriangle, ArrowRight } from "lucide-react";
import { Button } from "@/components/ui";
import { cn } from "@/lib/cn";

export interface MissingFxBannerProps {
  currencies: readonly string[];
  onOpenCurrencies?: () => void;
  className?: string;
}

/**
 * Compact utilitarian alert surfacing foreign currencies lacking reachable FX rates
 * to the vault base currency.
 */
export function MissingFxBanner({ currencies, onOpenCurrencies, className }: MissingFxBannerProps) {
  if (currencies.length === 0) {
    return null;
  }

  return (
    <div
      role="status"
      aria-label="Missing FX rates warning"
      className={cn(
        "flex flex-wrap items-center justify-between gap-3 rounded-md border border-warning-border bg-warning-subtle px-3.5 py-2.5 text-xs text-warning",
        className,
      )}
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <AlertTriangle aria-hidden="true" className="h-4 w-4 shrink-0" />
        <p className="min-w-0 leading-snug">
          <span className="font-medium">Missing FX rates:</span>{" "}
          <span className="font-mono font-semibold">{currencies.join(", ")}</span>{" "}
          <span className="text-ink-secondary">
            — consolidated base-currency totals exclude unconverted postings until a rate is
            recorded.
          </span>
        </p>
      </div>
      {onOpenCurrencies && (
        <Button
          type="button"
          size="xs"
          variant="secondary"
          rightIcon={<ArrowRight className="h-3 w-3" />}
          onClick={onOpenCurrencies}
        >
          Open FX Desk
        </Button>
      )}
    </div>
  );
}
