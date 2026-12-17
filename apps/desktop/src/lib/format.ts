import type { FinncaError } from "@/lib/bindings";

export interface FormatMoneyOptions {
  showSign?: boolean;
  privacyBlur?: boolean;
}

export interface SplitAccountPathResult {
  root: string;
  middle: string[];
  leaf: string;
}

const PRIVACY_MASK = "••••••";
const MAX_EXPONENT = 8;

function isTightCurrencySymbol(symbol: string): boolean {
  return symbol.length === 1 && !/[A-Za-z0-9]/.test(symbol);
}

function groupThousands(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/**
 * Formats integer minor currency units into a human-readable string using exact
 * `BigInt` division and modulo so floating-point rounding never occurs.
 */
export function formatMinorMoney(
  amountMinor: number,
  exponent: number,
  symbol: string,
  options?: FormatMoneyOptions,
): string {
  if (options?.privacyBlur) {
    return PRIVACY_MASK;
  }

  if (!Number.isFinite(amountMinor)) {
    return "—";
  }

  const safeExponent = Math.max(0, Math.min(MAX_EXPONENT, Math.trunc(exponent)));
  const minor = BigInt(Math.trunc(amountMinor));
  const isNegative = minor < 0n;
  const isPositive = minor > 0n;
  const absMinor = isNegative ? -minor : minor;

  const divisor = 10n ** BigInt(safeExponent);
  const wholePart = absMinor / divisor;
  const fracPart = absMinor % divisor;

  const wholeFormatted = groupThousands(wholePart.toString());
  const numericFormatted =
    safeExponent > 0
      ? `${wholeFormatted}.${fracPart.toString().padStart(safeExponent, "0")}`
      : wholeFormatted;

  const signPrefix = isNegative ? "-" : isPositive && options?.showSign ? "+" : "";
  const trimmedSymbol = symbol.trim();

  if (trimmedSymbol.length === 0) {
    return `${signPrefix}${numericFormatted}`;
  }

  if (isTightCurrencySymbol(trimmedSymbol)) {
    return `${signPrefix}${trimmedSymbol}${numericFormatted}`;
  }

  return `${signPrefix}${trimmedSymbol} ${numericFormatted}`;
}

/**
 * Splits a colon-delimited flat account path into its root, intermediate segments, and leaf.
 */
export function splitAccountPath(path: string): SplitAccountPathResult {
  const segments = path.split(":").filter((segment) => segment.length > 0);
  if (segments.length === 0) {
    return { root: "", middle: [], leaf: "" };
  }
  if (segments.length === 1) {
    return { root: segments[0] ?? "", middle: [], leaf: "" };
  }
  return {
    root: segments[0] ?? "",
    middle: segments.slice(1, -1),
    leaf: segments[segments.length - 1] ?? "",
  };
}

/**
 * Formats a whole-second countdown into zero-padded `MM:SS` text.
 */
export function formatCountdown(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return "00:00";
  }
  const totalSeconds = Math.floor(seconds);
  const minutes = Math.floor(totalSeconds / 60);
  const remainingSeconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(remainingSeconds).padStart(2, "0")}`;
}

/**
 * Maps any backend `FinncaError` variant into a concise English UI error message.
 */
export function formatFinncaError(error: FinncaError): string {
  switch (error.code) {
    case "VaultLocked":
      return "Vault is locked. Unlock the vault to continue.";
    case "InvalidPassphrase":
      return "Incorrect master passphrase. Please check your entry and try again.";
    case "VaultAlreadyExists":
      return `A vault named "${error.details.name}" already exists.`;
    case "VaultNotFound":
      return `Vault "${error.details.id}" could not be found.`;
    case "InvalidPassword":
      return `Password does not meet security requirements: ${error.details.reason}`;
    case "UnbalancedJournal":
      return `Journal entry for ${error.details.currency} is unbalanced (net delta ${error.details.delta_minor} minor units).`;
    case "InvalidAmount":
      return `Invalid amount "${error.details.input}": ${error.details.reason}`;
    case "InvalidAccountPath":
      return `Invalid account path "${error.details.path}": ${error.details.reason}`;
    case "DuplicateAccountPath":
      return `Account path "${error.details.path}" already exists in this vault.`;
    case "ImmutableEntry":
      return `Posted entry "${error.details.entry_id}" is immutable and cannot be modified.`;
    case "CurrencyNotFound":
      return `Currency "${error.details.code}" was not found in the active catalog.`;
    case "InvalidExpression":
      return `Invalid arithmetic expression "${error.details.input}": ${error.details.reason}`;
    case "StorageError":
      return `Storage error: ${error.details.message}`;
    case "LockedPeriod":
      return `Period is locked: entry date ${error.details.entry_date} is before cutoff ${error.details.lock_before_date}.`;
    case "AccountNotFound":
      return `Account "${error.details.id}" could not be found.`;
    case "EntryNotFound":
      return `Journal entry "${error.details.id}" could not be found.`;
    case "CurrencyMismatch":
      return `Currency mismatch on account "${error.details.account_path}": expected ${error.details.expected}, got ${error.details.actual}.`;
    case "InvalidFxRate":
      return `Invalid exchange rate: ${error.details.reason}`;
    case "AccountArchived":
      return `Account "${error.details.path}" is archived and cannot accept new postings.`;
    case "AccountInUse":
      return error.details.message;
    default: {
      const exhaustive: never = error;
      return `Unexpected vault error: ${String(exhaustive)}`;
    }
  }
}
