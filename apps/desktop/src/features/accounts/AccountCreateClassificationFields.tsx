import {
  FieldLabel,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui";
import type { UserAccountType } from "./accountMeta";
import {
  AUTO_CLASSIFICATION,
  CASH_FLOW_ACTIVITIES,
  type CashEquivalentChoice,
  type CashFlowActivityChoice,
  formatCashEquivalentChoice,
} from "./accountMeta";

export interface AccountCreateClassificationFieldsProps {
  accountType: UserAccountType;
  cashFlowActivity: CashFlowActivityChoice;
  onCashFlowActivityChange: (value: CashFlowActivityChoice) => void;
  cashEquivalent: CashEquivalentChoice;
  onCashEquivalentChange: (value: CashEquivalentChoice) => void;
}

export function AccountCreateClassificationFields({
  accountType,
  cashFlowActivity,
  onCashFlowActivityChange,
  cashEquivalent,
  onCashEquivalentChange,
}: AccountCreateClassificationFieldsProps) {
  return (
    <div className="space-y-3 rounded-xs border border-hairline bg-canvas/60 px-3 py-3">
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono text-caption font-medium uppercase tracking-wider text-ink-muted">
          Classification
        </span>
        <span className="text-caption text-ink-muted">Reports &amp; cash flow</span>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <FieldLabel htmlFor="create-cash-flow-activity" hint="Auto infers from path">
            Cash Flow Activity
          </FieldLabel>
          <Select
            value={cashFlowActivity}
            onValueChange={(value) => onCashFlowActivityChange(value as CashFlowActivityChoice)}
          >
            <SelectTrigger id="create-cash-flow-activity" aria-label="Cash flow activity">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={AUTO_CLASSIFICATION}>Auto (Inferred)</SelectItem>
              {CASH_FLOW_ACTIVITIES.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  <span>{item.label}</span>
                  <span className="ml-2 text-label text-ink-muted">· {item.hint}</span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {accountType === "Asset" && (
          <div className="space-y-1.5">
            <FieldLabel htmlFor="create-cash-equivalent" hint="Liquidity treatment">
              Cash Equivalent
            </FieldLabel>
            <Select
              value={cashEquivalent}
              onValueChange={(value) => onCashEquivalentChange(value as CashEquivalentChoice)}
            >
              <SelectTrigger id="create-cash-equivalent" aria-label="Cash equivalent">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={AUTO_CLASSIFICATION}>Auto (Inferred)</SelectItem>
                <SelectItem value={formatCashEquivalentChoice(true)}>Cash equivalent</SelectItem>
                <SelectItem value={formatCashEquivalentChoice(false)}>Non-cash asset</SelectItem>
              </SelectContent>
            </Select>
          </div>
        )}
      </div>
      <p className="text-label text-ink-muted">
        Classification drives the cash flow statement, liquidity metrics, and runway. Auto uses
        path-based heuristics until overridden.
      </p>
    </div>
  );
}
