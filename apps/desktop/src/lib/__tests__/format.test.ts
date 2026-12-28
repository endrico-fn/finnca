import { beforeEach, describe, expect, it } from "vitest";
import type { VaultSettings_Serialize } from "@/lib/bindings";
import {
  formatCountdown,
  formatFinncaError,
  formatMinorMoney,
  splitAccountPath,
} from "@/lib/format";
import { useSessionStore } from "@/stores/sessionStore";

const TEST_SETTINGS: VaultSettings_Serialize = {
  baseCurrency: "IDR",
  fiscalYearStartMonth: 1,
  dateFormat: "YYYY-MM-DD",
  timeoutSeconds: 900,
  lockOnMinimize: false,
  lockOnSuspend: false,
  accountingPolicy: "FlexiblePersonal",
  lockBeforeDate: null,
  defaultEntryMode: "Quick",
  density: "Compact",
  animationLevel: "Full",
  privacyModeDefault: false,
};

describe("formatMinorMoney", () => {
  it("formats IDR (0 decimals) with single space after multi-char symbol", () => {
    expect(formatMinorMoney(150000, 0, "Rp")).toBe("Rp 150,000");
    expect(formatMinorMoney(-150000, 0, "Rp")).toBe("-Rp 150,000");
    expect(formatMinorMoney(0, 0, "Rp")).toBe("Rp 0");
  });

  it("formats USD (2 decimals) with tight single-char symbol attachment", () => {
    expect(formatMinorMoney(-2530, 2, "$")).toBe("-$25.30");
    expect(formatMinorMoney(-5, 2, "$")).toBe("-$0.05");
    expect(formatMinorMoney(0, 2, "$")).toBe("$0.00");
    expect(formatMinorMoney(1234567, 2, "€")).toBe("€12,345.67");
  });

  it("formats BTC (8 decimals) using exact BigInt arithmetic", () => {
    expect(formatMinorMoney(123456789, 8, "BTC")).toBe("BTC 1.23456789");
    expect(formatMinorMoney(5, 8, "BTC")).toBe("BTC 0.00000005");
    expect(formatMinorMoney(9007199254740991, 2, "$")).toBe("$90,071,992,547,409.91");
  });

  it("supports positive showSign and privacyBlur options", () => {
    expect(formatMinorMoney(2530, 2, "$", { showSign: true })).toBe("+$25.30");
    expect(formatMinorMoney(0, 2, "$", { showSign: true })).toBe("$0.00");
    expect(formatMinorMoney(-2530, 2, "$", { showSign: true })).toBe("-$25.30");
    expect(formatMinorMoney(2530, 2, "$", { privacyBlur: true })).toBe("••••••");
  });
});

describe("splitAccountPath", () => {
  it("splits multi-segment colon-delimited account paths", () => {
    expect(splitAccountPath("Assets:Bank:Wise:USD")).toEqual({
      root: "Assets",
      middle: ["Bank", "Wise"],
      leaf: "USD",
    });
  });

  it("handles 2-segment account paths with empty middle", () => {
    expect(splitAccountPath("Assets:Cash")).toEqual({
      root: "Assets",
      middle: [],
      leaf: "Cash",
    });
  });

  it("handles empty or single-segment edge paths cleanly", () => {
    expect(splitAccountPath("Assets")).toEqual({
      root: "Assets",
      middle: [],
      leaf: "",
    });
    expect(splitAccountPath("")).toEqual({
      root: "",
      middle: [],
      leaf: "",
    });
  });
});

describe("formatCountdown", () => {
  it("formats seconds into zero-padded MM:SS", () => {
    expect(formatCountdown(868)).toBe("14:28");
    expect(formatCountdown(25)).toBe("00:25");
    expect(formatCountdown(0)).toBe("00:00");
    expect(formatCountdown(-10)).toBe("00:00");
  });
});

describe("formatFinncaError", () => {
  it("produces clean English messages for all FinncaError variants", () => {
    expect(formatFinncaError({ code: "VaultLocked" })).toMatch(/locked/i);
    expect(formatFinncaError({ code: "InvalidPassphrase" })).toMatch(/passphrase/i);
    expect(
      formatFinncaError({ code: "VaultAlreadyExists", details: { name: "Business" } }),
    ).toContain("Business");
    expect(formatFinncaError({ code: "VaultNotFound", details: { id: "v-123" } })).toContain(
      "v-123",
    );
    expect(
      formatFinncaError({ code: "InvalidPassword", details: { reason: "too short" } }),
    ).toContain("too short");
    expect(
      formatFinncaError({
        code: "UnbalancedJournal",
        details: { currency: "USD", delta_minor: -250 },
      }),
    ).toContain("USD");
    expect(
      formatFinncaError({
        code: "UnbalancedJournal",
        details: { currency: "USD", delta_minor: -250 },
      }),
    ).toContain("-250");
    expect(
      formatFinncaError({
        code: "InvalidAmount",
        details: { input: "12.345", reason: "excess precision" },
      }),
    ).toContain("12.345");
    expect(
      formatFinncaError({
        code: "InvalidAccountPath",
        details: { path: "Bad:Root", reason: "unknown root" },
      }),
    ).toContain("Bad:Root");
    expect(
      formatFinncaError({ code: "DuplicateAccountPath", details: { path: "Assets:Cash" } }),
    ).toContain("Assets:Cash");
    expect(
      formatFinncaError({ code: "ImmutableEntry", details: { entry_id: "entry-9" } }),
    ).toContain("entry-9");
    expect(
      formatFinncaError({
        code: "ReconciliationDateNotIncreasing",
        details: {
          account_path: "Assets:Bank:Checking",
          last_statement_date: "2026-01-31",
          statement_date: "2026-01-31",
        },
      }),
    ).toContain("Assets:Bank:Checking");
    expect(
      formatFinncaError({
        code: "QuickEntryKindMismatch",
        details: {
          kind: "Transfer",
          from_account_type: "Asset",
          to_account_type: "Income",
        },
      }),
    ).toContain("Transfer");
    expect(formatFinncaError({ code: "CurrencyNotFound", details: { code: "XYZ" } })).toContain(
      "XYZ",
    );
    expect(
      formatFinncaError({
        code: "InvalidExpression",
        details: { input: "1/0", reason: "division by zero" },
      }),
    ).toContain("division by zero");
    expect(
      formatFinncaError({ code: "StorageError", details: { message: "disk full" } }),
    ).toContain("disk full");
    expect(
      formatFinncaError({
        code: "LockedPeriod",
        details: { entry_date: "2026-01-15", lock_before_date: "2026-02-01" },
      }),
    ).toContain("2026-02-01");
    expect(formatFinncaError({ code: "AccountNotFound", details: { id: "acc-1" } })).toContain(
      "acc-1",
    );
    expect(formatFinncaError({ code: "EntryNotFound", details: { id: "ent-1" } })).toContain(
      "ent-1",
    );
    expect(
      formatFinncaError({
        code: "CurrencyMismatch",
        details: { account_path: "Assets:Cash", expected: "USD", actual: "IDR" },
      }),
    ).toContain("Assets:Cash");
    expect(
      formatFinncaError({
        code: "InvalidFxRate",
        details: { reason: "rate must be positive" },
      }),
    ).toContain("rate must be positive");
    expect(
      formatFinncaError({
        code: "AccountArchived",
        details: { path: "Assets:OldBank" },
      }),
    ).toContain("Assets:OldBank");
    expect(
      formatFinncaError({
        code: "AccountInUse",
        details: { message: "Account is referenced by 2 posting(s)." },
      }),
    ).toContain("2 posting(s)");
  });
});

describe("useSessionStore", () => {
  beforeEach(() => {
    useSessionStore.setState({
      status: "booting",
      session: null,
      vaults: [],
      activeVaultId: null,
      warningSeconds: null,
      lockReason: null,
    });
  });

  it("setBootState selects register when empty and locked with active vault when present", () => {
    useSessionStore.getState().setBootState([]);
    expect(useSessionStore.getState().status).toBe("register");
    expect(useSessionStore.getState().activeVaultId).toBeNull();

    useSessionStore.getState().setBootState([
      {
        id: "vault-1",
        name: "Personal",
        filePath: "/tmp/personal.finnca",
        createdAt: "2026-01-01T00:00:00Z",
        lastOpenedAt: null,
        isActive: false,
        fileExists: true,
      },
      {
        id: "vault-2",
        name: "Business",
        filePath: "/tmp/business.finnca",
        createdAt: "2026-01-02T00:00:00Z",
        lastOpenedAt: null,
        isActive: true,
        fileExists: true,
      },
    ]);

    expect(useSessionStore.getState().status).toBe("locked");
    expect(useSessionStore.getState().activeVaultId).toBe("vault-2");
  });

  it("clearSensitiveState resets session and warningSeconds while locking with reason", () => {
    useSessionStore.getState().setUnlocked(
      {
        vaultId: "vault-1",
        vaultName: "Personal",
        filePath: "/tmp/personal.finnca",
        baseCurrency: "IDR",
        timeoutSeconds: 900,
        accountCount: 6,
        settings: TEST_SETTINGS,
      },
      [
        {
          id: "vault-1",
          name: "Personal",
          filePath: "/tmp/personal.finnca",
          createdAt: "2026-01-01T00:00:00Z",
          lastOpenedAt: "2026-01-02T00:00:00Z",
          isActive: true,
          fileExists: true,
        },
      ],
    );
    useSessionStore.getState().setWarningSeconds(30);

    useSessionStore.getState().clearSensitiveState("Timeout");

    const state = useSessionStore.getState();
    expect(state.session).toBeNull();
    expect(state.warningSeconds).toBeNull();
    expect(state.status).toBe("locked");
    expect(state.lockReason).toBe("Timeout");
    expect(state.activeVaultId).toBe("vault-1");
  });
});
