import type { BadgeTone } from "@/components/ui";
import type { AccountType, CashFlowActivity, CurrencyBalance, CurrencyDef } from "@/lib/bindings";
import { formatMinorMoney } from "@/lib/format";
import { clampExponent } from "@/lib/money";

export type UserAccountType = Exclude<AccountType, "Trading">;

export interface CashFlowActivityMeta {
  value: CashFlowActivity;
  label: string;
  hint: string;
}

const CASH_FLOW_ACTIVITY_META: Record<CashFlowActivity, CashFlowActivityMeta> = {
  Operating: {
    value: "Operating",
    label: "Operating",
    hint: "Day-to-day cash movement",
  },
  Investing: {
    value: "Investing",
    label: "Investing",
    hint: "Long-term asset purchases and disposals",
  },
  Financing: {
    value: "Financing",
    label: "Financing",
    hint: "Debt, equity, and capital flows",
  },
};

export const CASH_FLOW_ACTIVITIES: readonly CashFlowActivityMeta[] = [
  CASH_FLOW_ACTIVITY_META.Operating,
  CASH_FLOW_ACTIVITY_META.Investing,
  CASH_FLOW_ACTIVITY_META.Financing,
];

export function getCashFlowActivityMeta(activity: CashFlowActivity): CashFlowActivityMeta {
  return CASH_FLOW_ACTIVITY_META[activity];
}

export const AUTO_CLASSIFICATION = "auto";

export type CashFlowActivityChoice = typeof AUTO_CLASSIFICATION | CashFlowActivity;
export type CashEquivalentChoice = typeof AUTO_CLASSIFICATION | "cash" | "non-cash";

export function parseCashEquivalentChoice(value: CashEquivalentChoice): boolean | null {
  if (value === "cash") {
    return true;
  }
  if (value === "non-cash") {
    return false;
  }
  return null;
}

export function formatCashEquivalentChoice(value: boolean): Exclude<CashEquivalentChoice, "auto"> {
  return value ? "cash" : "non-cash";
}

export interface AccountTypeMeta<TType extends AccountType = AccountType> {
  type: TType;
  label: string;
  tabLabel: string;
  rootPrefix: string;
  badgeTone: BadgeTone;
  requiresSingleCurrency: boolean;
  examplePath: string;
}

export const USER_ACCOUNT_TYPES: readonly [
  AccountTypeMeta<"Asset">,
  AccountTypeMeta<"Liability">,
  AccountTypeMeta<"Equity">,
  AccountTypeMeta<"Income">,
  AccountTypeMeta<"Expense">,
] = [
  {
    type: "Asset",
    label: "Asset",
    tabLabel: "Assets",
    rootPrefix: "Assets",
    badgeTone: "accent",
    requiresSingleCurrency: true,
    examplePath: "Assets:Bank:Wise",
  },
  {
    type: "Liability",
    label: "Liability",
    tabLabel: "Liabilities",
    rootPrefix: "Liabilities",
    badgeTone: "warning",
    requiresSingleCurrency: true,
    examplePath: "Liabilities:Card:Visa",
  },
  {
    type: "Equity",
    label: "Equity",
    tabLabel: "Equity",
    rootPrefix: "Equity",
    badgeTone: "info",
    requiresSingleCurrency: false,
    examplePath: "Equity:Capital:Owner",
  },
  {
    type: "Income",
    label: "Income",
    tabLabel: "Income",
    rootPrefix: "Income",
    badgeTone: "positive",
    requiresSingleCurrency: false,
    examplePath: "Income:Salary:Primary",
  },
  {
    type: "Expense",
    label: "Expense",
    tabLabel: "Expenses",
    rootPrefix: "Expenses",
    badgeTone: "negative",
    requiresSingleCurrency: false,
    examplePath: "Expenses:Business:Cloud",
  },
] as const;

const ACCOUNT_TYPE_MAP: Record<AccountType, AccountTypeMeta> = {
  Asset: USER_ACCOUNT_TYPES[0],
  Liability: USER_ACCOUNT_TYPES[1],
  Equity: USER_ACCOUNT_TYPES[2],
  Income: USER_ACCOUNT_TYPES[3],
  Expense: USER_ACCOUNT_TYPES[4],
  Trading: {
    type: "Trading",
    label: "Trading",
    tabLabel: "Trading",
    rootPrefix: "Trading",
    badgeTone: "neutral",
    requiresSingleCurrency: true,
    examplePath: "Trading:FX:USD",
  },
};

const ROOT_SEGMENT_TO_TYPE: Record<string, UserAccountType> = {
  Assets: "Asset",
  Liabilities: "Liability",
  Equity: "Equity",
  Income: "Income",
  Expenses: "Expense",
};

const ALL_ROOT_SEGMENTS = new Set<string>([...Object.keys(ROOT_SEGMENT_TO_TYPE), "Trading"]);
const MAX_PATH_DEPTH = 8;

export function getAccountTypeMeta(type: AccountType): AccountTypeMeta {
  return ACCOUNT_TYPE_MAP[type];
}

export function inferAccountTypeFromPath(path: string): UserAccountType | null {
  const firstSegment = path.trim().split(":")[0];
  if (!firstSegment) {
    return null;
  }
  return ROOT_SEGMENT_TO_TYPE[firstSegment] ?? null;
}

export function replacePathRootPrefix(currentPath: string, nextType: UserAccountType): string {
  const trimmed = currentPath.trim();
  const nextRoot = getAccountTypeMeta(nextType).rootPrefix;
  if (trimmed.length === 0) {
    return `${nextRoot}:`;
  }

  const segments = trimmed.split(":");
  if (ALL_ROOT_SEGMENTS.has(segments[0] ?? "")) {
    if (segments.length === 1 || (segments.length === 2 && segments[1] === "")) {
      return `${nextRoot}:`;
    }
    return [nextRoot, ...segments.slice(1)].join(":");
  }

  return `${nextRoot}:${trimmed}`;
}

export function validateAccountPathInput(
  raw: string,
  options?: { expectedType?: AccountType },
): string | null {
  if (raw.length === 0) {
    return "Account path is required.";
  }
  if (raw !== raw.trim()) {
    return "Account path cannot have leading or trailing whitespace.";
  }
  if (raw.startsWith(":") || raw.endsWith(":")) {
    return "Account path cannot start or end with ':'.";
  }

  const segments = raw.split(":");
  if (segments.length < 2) {
    return "Account path must include a root segment and at least one sub-account (e.g. Assets:Bank).";
  }
  if (segments.length > MAX_PATH_DEPTH) {
    return `Account path cannot exceed ${MAX_PATH_DEPTH} segments.`;
  }

  for (const segment of segments) {
    if (segment.length === 0) {
      return "Account path cannot contain empty segments.";
    }
    if (segment !== segment.trim()) {
      return "Account path segments cannot have leading or trailing whitespace.";
    }
  }

  const root = segments[0] ?? "";
  const inferred = ROOT_SEGMENT_TO_TYPE[root];
  if (!inferred) {
    return "Root segment must be one of: Assets, Liabilities, Equity, Income, or Expenses.";
  }

  if (options?.expectedType && inferred !== options.expectedType) {
    const expectedRoot = getAccountTypeMeta(options.expectedType).rootPrefix;
    return `Root segment must remain "${expectedRoot}".`;
  }

  return null;
}

export interface BalanceSortValue {
  hasBaseComparable: boolean;
  baseMinorTotal: number;
  unconvertedMajorTotal: number;
  currencyTiebreaker: string;
}

export function computeSortableBalanceValue(
  balances: readonly CurrencyBalance[],
  baseCurrency: string,
): BalanceSortValue {
  if (balances.length === 0) {
    return {
      hasBaseComparable: true,
      baseMinorTotal: 0,
      unconvertedMajorTotal: 0,
      currencyTiebreaker: "",
    };
  }

  let hasBaseComparable = false;
  let baseMinorTotal = 0;
  let unconvertedMajorTotal = 0;
  const unconvertedCodes: string[] = [];

  for (const balance of balances) {
    if (balance.baseEquivalentMinor !== null && balance.baseEquivalentMinor !== undefined) {
      hasBaseComparable = true;
      baseMinorTotal += balance.baseEquivalentMinor;
    } else if (balance.currencyCode === baseCurrency) {
      hasBaseComparable = true;
      baseMinorTotal += balance.amountMinor;
    } else {
      const safeExponent = clampExponent(balance.exponent);
      unconvertedMajorTotal += balance.amountMinor / 10 ** safeExponent;
      unconvertedCodes.push(balance.currencyCode);
    }
  }

  return {
    hasBaseComparable,
    baseMinorTotal,
    unconvertedMajorTotal,
    currencyTiebreaker: unconvertedCodes.sort().join(","),
  };
}

export function compareBalanceSortValues(a: BalanceSortValue, b: BalanceSortValue): number {
  if (a.hasBaseComparable !== b.hasBaseComparable) {
    return a.hasBaseComparable ? -1 : 1;
  }
  if (a.baseMinorTotal !== b.baseMinorTotal) {
    return a.baseMinorTotal < b.baseMinorTotal ? -1 : 1;
  }
  if (a.unconvertedMajorTotal !== b.unconvertedMajorTotal) {
    return a.unconvertedMajorTotal < b.unconvertedMajorTotal ? -1 : 1;
  }
  return a.currencyTiebreaker.localeCompare(b.currencyTiebreaker);
}

export function formatBaseEquivalent(
  balance: CurrencyBalance,
  baseCurrency: string,
  baseCurrencyDef: CurrencyDef | undefined,
  privacyMode: boolean,
): string | null {
  if (
    balance.baseEquivalentMinor === null ||
    balance.baseEquivalentMinor === undefined ||
    balance.currencyCode === baseCurrency ||
    !baseCurrencyDef
  ) {
    return null;
  }

  return `≈ ${formatMinorMoney(
    balance.baseEquivalentMinor,
    baseCurrencyDef.exponent,
    baseCurrencyDef.symbol,
    { privacyBlur: privacyMode },
  )}`;
}
