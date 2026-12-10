import type { BadgeTone } from "@/components/ui";
import type { AccountType, CurrencyBalance, CurrencyDef } from "@/lib/bindings";
import { formatMinorMoney } from "@/lib/format";

export type UserAccountType = Exclude<AccountType, "Trading">;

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

/**
 * Returns display, badge, and currency constraint metadata for an account type.
 */
export function getAccountTypeMeta(type: AccountType): AccountTypeMeta {
  return ACCOUNT_TYPE_MAP[type];
}

/**
 * Infers a user-editable `AccountType` when a path begins with a canonical root segment.
 */
export function inferAccountTypeFromPath(path: string): UserAccountType | null {
  const firstSegment = path.trim().split(":")[0];
  if (!firstSegment) {
    return null;
  }
  return ROOT_SEGMENT_TO_TYPE[firstSegment] ?? null;
}

/**
 * Replaces or prepends the canonical root prefix on an account path when switching root types.
 */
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

/**
 * Validates flat colon-delimited account path syntax matching core Rust rules.
 */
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

/**
 * Validates strict calendar `YYYY-MM-DD` dates.
 */
export function isValidIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const [yearStr, monthStr, dayStr] = value.split("-");
  const year = Number(yearStr);
  const month = Number(monthStr);
  const day = Number(dayStr);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
  );
}

/**
 * Returns today's UTC date formatted as `YYYY-MM-DD`.
 */
export function getTodayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

export interface BalanceSortValue {
  hasBaseComparable: boolean;
  baseMinorTotal: number;
  unconvertedMajorTotal: number;
  currencyTiebreaker: string;
}

/**
 * Computes a scale-safe sort key for multi-currency account balance sorting.
 * Only balances in `baseCurrency` or with a known `baseEquivalentMinor` contribute
 * to `baseMinorTotal`; unconvertible foreign balances are normalized to major units.
 */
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
      const safeExponent = Math.max(0, Math.min(8, Math.trunc(balance.exponent)));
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

/**
 * Total-order comparator for `BalanceSortValue` keeping base/converted balances
 * separate from unconvertible foreign-only balances.
 */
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

/**
 * Formats a foreign balance's base-currency equivalent when available and distinct from base.
 */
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
