import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Badge,
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  SegmentedControl,
} from "@/components/ui";
import {
  useVaultAccounts,
  useVaultCurrencies,
  useVaultSettings,
  useVaultTags,
} from "@/hooks/useVaultQueries";
import type { CurrencyDef, LedgerEntryDetail_Serialize, QuickEntryKind } from "@/lib/bindings";
import { cn } from "@/lib/cn";
import { getTodayIsoDate } from "@/lib/dates";
import { isEditableKeyboardTarget } from "@/lib/dom";
import { formatMinorBigIntDecimal } from "@/lib/money";
import { formatShortcutChord } from "@/lib/platform";
import { useSessionStore } from "@/stores/sessionStore";
import { type EntryComposerMode, useUiStore } from "@/stores/uiStore";
import { type QuickDraftSeed, QuickInputBar } from "./QuickInputBar";
import { type SplitDraftSeed, SplitJournalComposer } from "./SplitJournalComposer";

function buildQuickDraftFromEntry(
  entry: LedgerEntryDetail_Serialize,
  nonce: number,
): QuickDraftSeed | null {
  if (entry.entryMode !== "Quick") {
    return null;
  }
  const userPostings = entry.postings.filter((posting) => !posting.isSystemAccount);
  const fromPosting = userPostings.find((posting) => posting.amountMinor < 0);
  const toPosting = userPostings.find((posting) => posting.amountMinor > 0);
  if (userPostings.length !== 2 || !fromPosting || !toPosting) {
    return null;
  }

  let kind: QuickEntryKind = "Transfer";
  if (toPosting.accountType === "Expense") {
    kind = "Expense";
  } else if (fromPosting.accountType === "Income") {
    kind = "Income";
  }

  const isCrossCurrency = fromPosting.currencyCode !== toPosting.currencyCode;
  return {
    nonce,
    kind,
    entryDate: getTodayIsoDate(),
    payee: entry.payee,
    description: entry.description,
    fromAccountId: fromPosting.accountId,
    toAccountId: toPosting.accountId,
    amountExpression: formatMinorBigIntDecimal(
      BigInt(-fromPosting.amountMinor),
      fromPosting.exponent,
    ),
    currencyCode: fromPosting.currencyCode,
    targetAmountExpression: isCrossCurrency
      ? formatMinorBigIntDecimal(BigInt(toPosting.amountMinor), toPosting.exponent)
      : "",
    fxRateDecimal: "",
    tags: entry.tags.map((tag) => tag.name),
  };
}

function buildSplitDraftFromEntry(
  entry: LedgerEntryDetail_Serialize,
  nonce: number,
): SplitDraftSeed {
  const sourcePostings = entry.postings.filter((posting) => !posting.isSystemAccount);
  const currencies = new Set(sourcePostings.map((posting) => posting.currencyCode));
  // For multi-currency entries that rely on Trading:FX clearing legs to balance each currency,
  // retain all postings so the duplicated split remains balanced instead of losing its FX offsets.
  const linesToCopy =
    sourcePostings.length >= 2 && currencies.size <= 1 ? sourcePostings : entry.postings;

  return {
    nonce,
    entryDate: getTodayIsoDate(),
    payee: entry.payee,
    description: entry.description,
    referenceNo: entry.referenceNo,
    tags: entry.tags.map((tag) => tag.name),
    lines: linesToCopy.map((posting) => {
      const isDebit = posting.amountMinor > 0;
      const absMinor = isDebit ? BigInt(posting.amountMinor) : BigInt(-posting.amountMinor);
      const formatted = formatMinorBigIntDecimal(absMinor, posting.exponent);
      return {
        accountId: posting.accountId,
        currencyCode: posting.currencyCode,
        debitText: isDebit ? formatted : "",
        creditText: !isDebit ? formatted : "",
        memo: posting.memo,
      };
    }),
  };
}

export function NewEntryModal() {
  const status = useSessionStore((state) => state.status);
  const session = useSessionStore((state) => state.session);
  const activeVaultId = useSessionStore((state) => state.activeVaultId);

  const entryComposerOpen = useUiStore((state) => state.entryComposerOpen);
  const requestedMode = useUiStore((state) => state.entryComposerMode);
  const editingEntry = useUiStore((state) => state.entryComposerEditing);
  const duplicateSource = useUiStore((state) => state.entryComposerDuplicateSource);
  const entryComposerNonce = useUiStore((state) => state.entryComposerNonce);
  const closeEntryComposer = useUiStore((state) => state.closeEntryComposer);

  const vaultId = session?.vaultId ?? activeVaultId ?? undefined;
  const queriesEnabled = status === "unlocked" && entryComposerOpen && Boolean(vaultId);

  const [composerMode, setComposerMode] = useState<EntryComposerMode>("quick");
  const [hasUserSelectedMode, setHasUserSelectedMode] = useState(false);
  const [keepOpen, setKeepOpen] = useState(false);
  const [quickDraftSeed, setQuickDraftSeed] = useState<QuickDraftSeed | null>(null);
  const [splitDraftSeed, setSplitDraftSeed] = useState<SplitDraftSeed | null>(null);
  const [quickFocusNonce, setQuickFocusNonce] = useState(0);

  const lastVaultIdRef = useRef(vaultId);
  useEffect(() => {
    if (lastVaultIdRef.current !== vaultId) {
      lastVaultIdRef.current = vaultId;
      setKeepOpen(false);
    }
  }, [vaultId]);

  const settingsQuery = useVaultSettings({ enabled: queriesEnabled });
  const accountsQuery = useVaultAccounts({ enabled: queriesEnabled });
  const currenciesQuery = useVaultCurrencies({ enabled: queriesEnabled });
  const tagsQuery = useVaultTags({ enabled: queriesEnabled });

  useEffect(() => {
    if (!entryComposerOpen) {
      setQuickDraftSeed(null);
      setSplitDraftSeed(null);
      return;
    }

    if (editingEntry) {
      setComposerMode("split");
      setHasUserSelectedMode(true);
      setQuickDraftSeed(null);
      setSplitDraftSeed(null);
      return;
    }

    if (duplicateSource) {
      const quickSeed =
        requestedMode === "split"
          ? null
          : buildQuickDraftFromEntry(duplicateSource, entryComposerNonce);
      if (quickSeed) {
        setQuickDraftSeed(quickSeed);
        setSplitDraftSeed(null);
        setComposerMode("quick");
        setHasUserSelectedMode(true);
        return;
      }
      setQuickDraftSeed(null);
      setSplitDraftSeed(buildSplitDraftFromEntry(duplicateSource, entryComposerNonce));
      setComposerMode("split");
      setHasUserSelectedMode(true);
      return;
    }

    setQuickDraftSeed(null);
    setSplitDraftSeed(null);
    if (requestedMode) {
      setComposerMode(requestedMode);
      setHasUserSelectedMode(true);
    } else {
      const preferred: EntryComposerMode =
        settingsQuery.data?.defaultEntryMode === "Split" ? "split" : "quick";
      setComposerMode(preferred);
      setHasUserSelectedMode(false);
    }
  }, [
    entryComposerOpen,
    entryComposerNonce,
    editingEntry,
    duplicateSource,
    requestedMode,
    settingsQuery.data?.defaultEntryMode,
  ]);

  useEffect(() => {
    if (
      entryComposerOpen &&
      !editingEntry &&
      !duplicateSource &&
      !requestedMode &&
      !hasUserSelectedMode &&
      settingsQuery.data?.defaultEntryMode
    ) {
      setComposerMode(settingsQuery.data.defaultEntryMode === "Split" ? "split" : "quick");
    }
  }, [
    entryComposerOpen,
    editingEntry,
    duplicateSource,
    requestedMode,
    hasUserSelectedMode,
    settingsQuery.data?.defaultEntryMode,
  ]);

  useEffect(() => {
    if (!entryComposerOpen || editingEntry) {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.repeat || event.defaultPrevented) {
        return;
      }
      if (!event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) {
        return;
      }
      if (event.key.toLowerCase() !== "j") {
        return;
      }
      if (
        isEditableKeyboardTarget(event.target) ||
        isEditableKeyboardTarget(document.activeElement)
      ) {
        return;
      }

      event.preventDefault();
      setHasUserSelectedMode(true);
      setComposerMode((prev) => (prev === "quick" ? "split" : "quick"));
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [entryComposerOpen, editingEntry]);

  const accounts = accountsQuery.data ?? [];
  const currencies = currenciesQuery.data ?? [];
  const tags = tagsQuery.data ?? [];
  const baseCurrency = settingsQuery.data?.baseCurrency ?? session?.baseCurrency ?? "USD";

  const currencyByCode = useMemo(() => {
    const map = new Map<string, CurrencyDef>();
    for (const currency of currencies) {
      map.set(currency.code, currency);
    }
    return map;
  }, [currencies]);

  const consumeQuickDraft = useCallback(() => setQuickDraftSeed(null), []);
  const consumeSplitDraft = useCallback(() => setSplitDraftSeed(null), []);

  const isEditing = Boolean(editingEntry);
  const showSplitComposer = isEditing || composerMode === "split";

  const handleSaved = useCallback(() => {
    if (isEditing || !keepOpen) {
      closeEntryComposer();
      return;
    }
    setQuickFocusNonce((prev) => prev + 1);
  }, [closeEntryComposer, isEditing, keepOpen]);

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      closeEntryComposer();
    }
  };

  if (status !== "unlocked") {
    return null;
  }

  return (
    <Dialog open={entryComposerOpen} onOpenChange={handleOpenChange}>
      <DialogContent
        className={cn(
          "flex max-h-[88vh] flex-col overflow-hidden p-0",
          showSplitComposer ? "max-w-3xl" : "max-w-[660px]",
        )}
      >
        <DialogHeader className="shrink-0 px-5 py-3 pr-11">
          <div className="flex items-center justify-between gap-4">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <DialogTitle>{isEditing ? "Edit Journal Entry" : "New Journal Entry"}</DialogTitle>
                <Badge tone="accent" mono size="xs">
                  {baseCurrency}
                </Badge>
              </div>
              <DialogDescription className="mt-0.5 truncate text-label">
                {isEditing
                  ? "Modify multi-line postings while preserving per-currency zero-sum balance."
                  : "Record balanced double-entry transactions from anywhere."}
              </DialogDescription>
            </div>

            {isEditing ? (
              <Badge tone="neutral" mono size="xs" className="shrink-0">
                SPLIT MODE LOCKED
              </Badge>
            ) : (
              <SegmentedControl
                ariaLabel="Journal composer mode"
                value={composerMode}
                onValueChange={(value) => {
                  setHasUserSelectedMode(true);
                  setComposerMode(value);
                }}
                className="shrink-0"
                options={[
                  { value: "quick", label: "Quick Entry" },
                  {
                    value: "split",
                    label: (
                      <>
                        <span>Split Journal</span>
                        <kbd className="ml-0.5 hidden h-4 items-center rounded-xs border border-hairline-strong bg-canvas px-1 font-mono text-micro leading-none text-ink-muted sm:inline-flex">
                          ⇧J
                        </kbd>
                      </>
                    ),
                  },
                ]}
              />
            )}
          </div>
        </DialogHeader>

        <DialogBody className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {showSplitComposer ? (
            <SplitJournalComposer
              accounts={accounts}
              currencies={currencies}
              currencyByCode={currencyByCode}
              tags={tags}
              baseCurrency={baseCurrency}
              editingEntry={editingEntry}
              initialDraft={splitDraftSeed}
              onDraftConsumed={consumeSplitDraft}
              onSaved={handleSaved}
              onCancelEdit={closeEntryComposer}
            />
          ) : (
            <QuickInputBar
              accounts={accounts}
              currencies={currencies}
              currencyByCode={currencyByCode}
              tags={tags}
              baseCurrency={baseCurrency}
              focusNonce={quickFocusNonce}
              initialDraft={quickDraftSeed}
              onDraftConsumed={consumeQuickDraft}
              onSaved={handleSaved}
            />
          )}
        </DialogBody>

        {!isEditing && (
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-hairline bg-canvas/50 px-5 py-2.5 text-label text-ink-muted">
            <label className="inline-flex min-h-6 cursor-pointer items-center gap-2 text-xs text-ink-secondary select-none">
              <input
                type="checkbox"
                checked={keepOpen}
                onChange={(event) => setKeepOpen(event.target.checked)}
                className="h-4 w-4 rounded-xs border-hairline-strong bg-canvas accent-accent cursor-pointer"
              />
              <span>Keep open after posting</span>
            </label>

            <div className="flex flex-wrap items-center gap-3 font-mono text-caption text-ink-muted">
              <span className="inline-flex items-center gap-1">
                <kbd className="rounded-xs border border-hairline-strong bg-surface px-1 py-0.5 text-ink">
                  Shift+J
                </kbd>
                <span>switch mode</span>
              </span>
              <span className="inline-flex items-center gap-1">
                <kbd className="rounded-xs border border-hairline-strong bg-surface px-1 py-0.5 text-ink">
                  {formatShortcutChord(["Ctrl", "Enter"])}
                </kbd>
                <span>save</span>
              </span>
              <span className="inline-flex items-center gap-1">
                <kbd className="rounded-xs border border-hairline-strong bg-surface px-1 py-0.5 text-ink">
                  Esc
                </kbd>
                <span>close</span>
              </span>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
