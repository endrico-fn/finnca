import type { BadgeTone } from "@/components/ui";
import type { CurrencyDef, ScheduledEntryItem } from "@/lib/bindings";
import {
  formatMinorBigIntMoney,
  PRIVACY_MASK,
  parsePositiveDecimalToMinorBigInt,
} from "@/lib/money";

export function formatScheduledDisplayAmount(
  item: ScheduledEntryItem,
  currencyByCode: ReadonlyMap<string, CurrencyDef>,
  baseCurrency: string,
  privacyMode: boolean,
): string {
  if (privacyMode) {
    return PRIVACY_MASK;
  }
  const currencyCode = item.template.currencyCode ?? baseCurrency;
  const currency = currencyByCode.get(currencyCode);
  if (currency) {
    const minor = parsePositiveDecimalToMinorBigInt(
      item.template.amountExpression,
      currency.exponent,
    );
    if (minor !== null) {
      return formatMinorBigIntMoney(minor, currency.exponent, currency.symbol);
    }
    return `${currency.symbol} ${item.template.amountExpression}`;
  }
  return `${currencyCode} ${item.template.amountExpression}`;
}

export function getDueBadge(item: ScheduledEntryItem): { label: string; tone: BadgeTone } {
  if (!item.isActive) {
    return { label: "Paused", tone: "neutral" };
  }
  if (item.isOverdue) {
    const overdueDays = Math.abs(item.daysUntilDue);
    return { label: `Overdue ${overdueDays}d`, tone: "negative" };
  }
  if (item.isDueToday) {
    return { label: "Due Today", tone: "warning" };
  }
  return { label: `In ${item.daysUntilDue}d`, tone: "info" };
}
