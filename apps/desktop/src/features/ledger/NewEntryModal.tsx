import { QueryClientContext, useQuery } from "@tanstack/react-query";
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import {
  Badge,
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Tabs,
  TabsList,
  TabsTrigger,
} from "@/components/ui";
import { getTodayIsoDate } from "@/features/accounts/accountMeta";
import { accountListQueryKey } from "@/features/accounts/queryKeys";
import {
  type CurrencyDef,
  commands,
  type LedgerEntryDetail_Serialize,
  type QuickEntryKind,
} from "@/lib/bindings";
import { cn } from "@/lib/cn";
import { currenciesCatalogQueryKey, fetchCurrenciesFromIpc } from "@/lib/currencies";
import { formatFinncaError } from "@/lib/format";
import { queryClient as sharedQueryClient } from "@/lib/queryClient";
import { useSessionStore } from "@/stores/sessionStore";
import { type EntryComposerMode, useUiStore } from "@/stores/uiStore";
import { type QuickDraftSeed, QuickInputBar } from "./QuickInputBar";
import { tagsQueryKey, vaultSettingsQueryKey } from "./queryKeys";
import { type SplitDraftSeed, SplitJournalComposer } from "./SplitJournalComposer";
import { formatMinorBigIntDecimal } from "./splitMath";

function isEditableKeyboardTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  if (target.isContentEditable) {
    return true;
  }
  const tagName = target.tagName;
  if (tagName === "INPUT" || tagName === "TEXTAREA" || tagName === "SELECT") {
    return true;
  }
  return Boolean(target.closest('[contenteditable="true"], [role="textbox"]'));
}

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
  const linesToCopy = sourcePostings.length >= 2 ? sourcePostings : entry.postings;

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

/**
 * Global floating journal entry composer modal supporting both Quick Entry and
 * multi-line Split Journal capture from any workbench route without navigation.
 */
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

  const contextQueryClient = useContext(QueryClientContext);
  const activeQueryClient = contextQueryClient ?? sharedQueryClient;

  const vaultId = session?.vaultId ?? activeVaultId ?? undefined;
  const queriesEnabled = status === "unlocked" && entryComposerOpen && Boolean(vaultId);

  const [composerMode, setComposerMode] = useState<EntryComposerMode>("quick");
  const [hasUserSelectedMode, setHasUserSelectedMode] = useState(false);
  const [keepOpen, setKeepOpen] = useState(false);
  const [quickDraftSeed, setQuickDraftSeed] = useState<QuickDraftSeed | null>(null);
  const [splitDraftSeed, setSplitDraftSeed] = useState<SplitDraftSeed | null>(null);
  const [quickFocusNonce, setQuickFocusNonce] = useState(0);

  // Reset sticky keepOpen preference when switching vaults while unlocked
  const lastVaultIdRef = useRef(vaultId);
  useEffect(() => {
    if (lastVaultIdRef.current !== vaultId) {
      lastVaultIdRef.current = vaultId;
      setKeepOpen(false);
    }
  }, [vaultId]);

  const settingsQuery = useQuery(
    {
      queryKey: vaultSettingsQueryKey(vaultId),
      enabled: queriesEnabled,
      queryFn: async () => {
        const result = await commands.getSettings();
        if (result.status === "error") {
          throw new Error(formatFinncaError(result.error));
        }
        return result.data;
      },
    },
    activeQueryClient,
  );

  const accountsQuery = useQuery(
    {
      queryKey: accountListQueryKey(vaultId, false, false),
      enabled: queriesEnabled,
      queryFn: async () => {
        const result = await commands.listAccounts({
          accountType: null,
          search: null,
          includeArchived: false,
          includeSystem: false,
        });
        if (result.status === "error") {
          throw new Error(formatFinncaError(result.error));
        }
        return result.data;
      },
    },
    activeQueryClient,
  );

  const currenciesQuery = useQuery(
    {
      queryKey: currenciesCatalogQueryKey(vaultId),
      enabled: queriesEnabled,
      queryFn: fetchCurrenciesFromIpc,
    },
    activeQueryClient,
  );

  const tagsQuery = useQuery(
    {
      queryKey: tagsQueryKey(vaultId),
      enabled: queriesEnabled,
      queryFn: async () => {
        const result = await commands.listTags();
        if (result.status === "error") {
          throw new Error(formatFinncaError(result.error));
        }
        return result.data;
      },
    },
    activeQueryClient,
  );

  // Initialize mode & draft seeds each time the composer opens (tracked by nonce)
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

  // Apply default entry mode once settings hydrate if the user hasn't manually switched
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

  // Shift+J mode toggle inside the open modal (when not editing and outside text inputs)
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
              <DialogDescription className="mt-0.5 truncate text-[11px]">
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
              <Tabs
                value={composerMode}
                onValueChange={(value) => {
                  setHasUserSelectedMode(true);
                  setComposerMode(value as EntryComposerMode);
                }}
                className="shrink-0"
              >
                <TabsList
                  variant="segmented"
                  aria-label="Journal composer mode"
                  className="h-7 p-0.5"
                >
                  <TabsTrigger value="quick" className="h-6 px-2.5 text-[11px]">
                    Quick Entry
                  </TabsTrigger>
                  <TabsTrigger value="split" className="h-6 px-2.5 text-[11px]">
                    <span>Split Journal</span>
                    <kbd className="ml-0.5 hidden h-4 items-center rounded-xs border border-hairline-strong bg-canvas px-1 font-mono text-[9px] leading-none text-ink-muted sm:inline-flex">
                      ⇧J
                    </kbd>
                  </TabsTrigger>
                </TabsList>
              </Tabs>
            )}
          </div>
        </DialogHeader>

        <DialogBody className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {showSplitComposer ? (
            <SplitJournalComposer
              embedded
              accounts={accounts}
              currencies={currencies}
              currencyByCode={currencyByCode}
              tags={tags}
              baseCurrency={baseCurrency}
              editingEntry={editingEntry}
              initialDraft={splitDraftSeed}
              onDraftConsumed={consumeSplitDraft}
              onSwitchToQuick={() => {
                setHasUserSelectedMode(true);
                setComposerMode("quick");
              }}
              onSaved={handleSaved}
              onCancelEdit={closeEntryComposer}
            />
          ) : (
            <QuickInputBar
              embedded
              accounts={accounts}
              currencies={currencies}
              currencyByCode={currencyByCode}
              tags={tags}
              baseCurrency={baseCurrency}
              focusNonce={quickFocusNonce}
              initialDraft={quickDraftSeed}
              onDraftConsumed={consumeQuickDraft}
              onSwitchToSplit={() => {
                setHasUserSelectedMode(true);
                setComposerMode("split");
              }}
              onSaved={handleSaved}
            />
          )}
        </DialogBody>

        {!isEditing && (
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-hairline bg-canvas/50 px-5 py-2.5 text-[11px] text-ink-muted">
            <label className="inline-flex items-center gap-2 text-xs text-ink-secondary select-none cursor-pointer">
              <input
                type="checkbox"
                checked={keepOpen}
                onChange={(event) => setKeepOpen(event.target.checked)}
                className="h-3.5 w-3.5 rounded-xs border-hairline-strong bg-canvas accent-accent cursor-pointer"
              />
              <span>Keep open after posting</span>
            </label>

            <div className="flex flex-wrap items-center gap-3 font-mono text-[10px] text-ink-muted">
              <span className="inline-flex items-center gap-1">
                <kbd className="rounded-xs border border-hairline-strong bg-surface px-1 py-0.5 text-ink">
                  Shift+J
                </kbd>
                <span>switch mode</span>
              </span>
              <span className="inline-flex items-center gap-1">
                <kbd className="rounded-xs border border-hairline-strong bg-surface px-1 py-0.5 text-ink">
                  Ctrl+Enter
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
