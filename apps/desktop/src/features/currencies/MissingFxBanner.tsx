import { AlertTriangle, ArrowRight } from "lucide-react";
import { AlertBanner, Button } from "@/components/ui";

export interface MissingFxBannerProps {
  currencies: readonly string[];
  onOpenCurrencies?: () => void;
  className?: string;
}

export function MissingFxBanner({ currencies, onOpenCurrencies, className }: MissingFxBannerProps) {
  if (currencies.length === 0) {
    return null;
  }

  return (
    <AlertBanner
      tone="warning"
      role="status"
      ariaLabel="Missing FX rates warning"
      icon={<AlertTriangle aria-hidden="true" className="h-4 w-4" />}
      className={className}
      action={
        onOpenCurrencies && (
          <Button
            type="button"
            size="xs"
            variant="secondary"
            rightIcon={<ArrowRight className="h-3 w-3" />}
            onClick={onOpenCurrencies}
          >
            Open FX Desk
          </Button>
        )
      }
    >
      <p className="leading-snug">
        <span className="font-medium">Missing FX rates:</span>{" "}
        <span className="font-mono font-semibold">{currencies.join(", ")}</span>{" "}
        <span className="text-ink-secondary">
          — consolidated base-currency totals exclude unconverted postings until a rate is recorded.
        </span>
      </p>
    </AlertBanner>
  );
}
