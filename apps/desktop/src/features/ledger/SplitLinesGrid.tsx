import { Plus, Trash2 } from "lucide-react";
import type { ReactNode } from "react";
import {
  AccountPathPicker,
  Badge,
  Button,
  Combobox,
  type ComboboxOption,
  Input,
} from "@/components/ui";
import type { AccountListItem } from "@/lib/bindings";
import { formatMinorBigIntDecimal, formatMinorBigIntMoney } from "@/lib/money";
import type { SplitCurrencyDeltasResult } from "./splitMath";

export interface SplitDraftLine {
  key: string;
  accountId: string;
  currencyCode: string;
  debitText: string;
  creditText: string;
  memo: string;
}

export interface SplitLinesGridProps {
  lines: readonly SplitDraftLine[];
  pickerAccounts: readonly AccountListItem[];
  accountsById: ReadonlyMap<string, AccountListItem>;
  currencyOptions: ComboboxOption[];
  deltasResult: SplitCurrencyDeltasResult;
  isSubmitting: boolean;
  onUpdateLine: (key: string, updater: (line: SplitDraftLine) => SplitDraftLine) => void;
  onAddLine: () => void;
  onRemoveLine: (key: string) => void;
  footerActions?: ReactNode;
}

export function SplitLinesGrid({
  lines,
  pickerAccounts,
  accountsById,
  currencyOptions,
  deltasResult,
  isSubmitting,
  onUpdateLine,
  onAddLine,
  onRemoveLine,
  footerActions,
}: SplitLinesGridProps) {
  const gridTemplateClass =
    "grid-cols-[minmax(175px,2fr)_116px_104px_104px_minmax(110px,1.2fr)_32px]";

  return (
    <>
      <div className="overflow-x-auto rounded-xs border border-hairline bg-canvas">
        <div className="min-w-[660px]">
          <div
            className={`grid ${gridTemplateClass} items-center gap-2 border-b border-hairline bg-elevated px-2.5 py-1.5 font-mono text-caption font-medium uppercase tracking-wider text-ink-muted`}
          >
            <span>Account Path</span>
            <span>Currency</span>
            <span className="text-right">Debit</span>
            <span className="text-right">Credit</span>
            <span>Memo</span>
            <span className="sr-only">Actions</span>
          </div>

          <div className="divide-y divide-hairline">
            {lines.map((line, index) => {
              const lineNum = index + 1;
              const account = line.accountId ? accountsById.get(line.accountId) : undefined;
              const currencyLocked = Boolean(account?.currencyCode);
              const includesSystem = Boolean(account?.isSystem);

              return (
                <div
                  key={line.key}
                  className={`grid ${gridTemplateClass} items-center gap-2 px-2.5 py-1.5`}
                >
                  <AccountPathPicker
                    ariaLabel={`Line ${lineNum} account`}
                    accounts={pickerAccounts}
                    value={line.accountId}
                    includeSystem={includesSystem}
                    onValueChange={(nextAccountId) => {
                      const selected = accountsById.get(nextAccountId);
                      onUpdateLine(line.key, (prev) => ({
                        ...prev,
                        accountId: nextAccountId,
                        currencyCode: selected?.currencyCode ?? prev.currencyCode,
                      }));
                    }}
                    placeholder="Select account..."
                    disabled={isSubmitting}
                    className="h-7 text-xs"
                  />

                  <Combobox
                    ariaLabel={`Line ${lineNum} currency`}
                    options={currencyOptions}
                    value={line.currencyCode}
                    compactSelected
                    onValueChange={(nextCode) =>
                      onUpdateLine(line.key, (prev) => ({
                        ...prev,
                        currencyCode: nextCode,
                      }))
                    }
                    disabled={isSubmitting || currencyLocked}
                    className="h-7 text-xs"
                  />

                  <Input
                    aria-label={`Line ${lineNum} debit`}
                    inputSize="sm"
                    mono
                    value={line.debitText}
                    onChange={(event) => {
                      const val = event.target.value;
                      onUpdateLine(line.key, (prev) => ({
                        ...prev,
                        debitText: val,
                        creditText: val.trim().length > 0 ? "" : prev.creditText,
                      }));
                    }}
                    placeholder="0.00"
                    className="text-right"
                    disabled={isSubmitting}
                  />

                  <Input
                    aria-label={`Line ${lineNum} credit`}
                    inputSize="sm"
                    mono
                    value={line.creditText}
                    onChange={(event) => {
                      const val = event.target.value;
                      onUpdateLine(line.key, (prev) => ({
                        ...prev,
                        creditText: val,
                        debitText: val.trim().length > 0 ? "" : prev.debitText,
                      }));
                    }}
                    placeholder="0.00"
                    className="text-right"
                    disabled={isSubmitting}
                  />

                  <Input
                    aria-label={`Line ${lineNum} memo`}
                    inputSize="sm"
                    value={line.memo}
                    onChange={(event) => {
                      const val = event.target.value;
                      onUpdateLine(line.key, (prev) => ({
                        ...prev,
                        memo: val,
                      }));
                    }}
                    placeholder="Line memo"
                    disabled={isSubmitting}
                  />

                  <Button
                    type="button"
                    variant="icon"
                    size="xs"
                    aria-label={`Remove line ${lineNum}`}
                    disabled={lines.length <= 2 || isSubmitting}
                    onClick={() => onRemoveLine(line.key)}
                  >
                    <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                  </Button>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xs border border-hairline bg-canvas px-3 py-2">
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="secondary"
            size="xs"
            leftIcon={<Plus className="h-3 w-3" />}
            onClick={onAddLine}
            disabled={isSubmitting}
          >
            Add Line
          </Button>

          <span className="h-4 w-px bg-hairline" aria-hidden="true" />

          {deltasResult.hasParseError && (
            <Badge tone="negative" mono size="sm">
              Invalid decimal amount
            </Badge>
          )}

          {deltasResult.deltas.length === 0 && !deltasResult.hasParseError ? (
            <span className="font-mono text-label text-ink-muted">
              Enter debit & credit amounts to verify zero-sum delta
            </span>
          ) : (
            deltasResult.deltas.map((delta) => (
              <Badge
                key={delta.currencyCode}
                tone={delta.isBalanced ? "positive" : "negative"}
                mono
                size="sm"
              >
                {delta.isBalanced
                  ? `${delta.currencyCode} Δ ${formatMinorBigIntDecimal(0n, delta.exponent)} ✓`
                  : `${delta.currencyCode} Δ ${formatMinorBigIntMoney(
                      delta.deltaMinor,
                      delta.exponent,
                      delta.symbol,
                      { showSign: true },
                    )}`}
              </Badge>
            ))
          )}
        </div>

        {footerActions && <div className="flex items-center gap-2">{footerActions}</div>}
      </div>
    </>
  );
}
