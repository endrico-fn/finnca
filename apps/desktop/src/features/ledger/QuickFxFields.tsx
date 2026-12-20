import { ArrowRightLeft } from "lucide-react";
import { Badge, FieldLabel, Input } from "@/components/ui";

export interface QuickFxFieldsProps {
  sourceCurrency: string;
  targetCurrency: string;
  targetAmountExpression: string;
  fxRateDecimal: string;
  disabled: boolean;
  onTargetAmountChange: (value: string) => void;
  onFxRateChange: (value: string) => void;
}

export function QuickFxFields({
  sourceCurrency,
  targetCurrency,
  targetAmountExpression,
  fxRateDecimal,
  disabled,
  onTargetAmountChange,
  onFxRateChange,
}: QuickFxFieldsProps) {
  return (
    <div className="space-y-2.5 rounded-xs border border-info-border bg-canvas px-3 py-2.5">
      <div className="flex items-center gap-2">
        <ArrowRightLeft aria-hidden="true" className="h-3.5 w-3.5 text-info" />
        <Badge tone="info" mono size="xs">
          FX Clearing: {sourceCurrency} → {targetCurrency}
        </Badge>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <FieldLabel htmlFor="quick-entry-target-amount">
            Target Amount ({targetCurrency})
          </FieldLabel>
          <Input
            id="quick-entry-target-amount"
            inputSize="sm"
            mono
            value={targetAmountExpression}
            onChange={(event) => onTargetAmountChange(event.target.value)}
            placeholder={`Amount in ${targetCurrency}`}
            disabled={disabled}
          />
        </div>

        <div className="space-y-1">
          <FieldLabel htmlFor="quick-entry-fx-rate">
            FX Rate (1 {sourceCurrency} = ? {targetCurrency})
          </FieldLabel>
          <Input
            id="quick-entry-fx-rate"
            inputSize="sm"
            mono
            value={fxRateDecimal}
            onChange={(event) => onFxRateChange(event.target.value)}
            placeholder="e.g. 16000"
            disabled={disabled}
          />
        </div>
      </div>
    </div>
  );
}
