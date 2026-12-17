import { Layers, Plus, Save, Send, Trash2, X } from "lucide-react";
import { type FormEvent, type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import {
  AccountPathPicker,
  Badge,
  Button,
  Combobox,
  FieldError,
  FieldLabel,
  Input,
  Panel,
  TagInput,
} from "@/components/ui";
import { getTodayIsoDate, isValidIsoDate } from "@/features/accounts/accountMeta";
import { ACCOUNTS_QUERY_KEY } from "@/features/accounts/queryKeys";
import {
  type AccountListItem,
  type CurrencyDef,
  commands,
  type LedgerEntryDetail_Serialize,
  type SplitLineInput_Serialize,
  type TagItem,
} from "@/lib/bindings";
import { toCurrencyComboboxOptions } from "@/lib/currencies";
import { formatFinncaError } from "@/lib/format";
import { queryClient } from "@/lib/queryClient";
import { useSessionStore } from "@/stores/sessionStore";
import { useUiStore } from "@/stores/uiStore";
import { LEDGER_QUERY_KEY, ledgerEntryQueryKey, TAGS_QUERY_KEY } from "./queryKeys";
import {
  computeSplitCurrencyDeltas,
  formatMinorBigIntDecimal,
  formatMinorBigIntMoney,
} from "./splitMath";

export interface SplitDraftLine {
  key: string;
  accountId: string;
  currencyCode: string;
  debitText: string;
  creditText: string;
  memo: string;
}

export interface SplitDraftSeed {
  nonce: number;
  entryDate: string;
  payee: string;
  description: string;
  referenceNo: string;
  tags: string[];
  lines: Array<{
    accountId: string;
    currencyCode: string;
    debitText: string;
    creditText: string;
    memo: string;
  }>;
}

export interface SplitJournalComposerProps {
  accounts: readonly AccountListItem[];
  currencies: readonly CurrencyDef[];
  currencyByCode: ReadonlyMap<string, CurrencyDef>;
  tags: readonly TagItem[];
  baseCurrency: string;
  embedded?: boolean;
  editingEntry?: LedgerEntryDetail_Serialize | null;
  initialDraft?: SplitDraftSeed | null;
  onDraftConsumed?: () => void;
  onSwitchToQuick?: () => void;
  onSaved?: (entry: LedgerEntryDetail_Serialize) => void;
  onCancelEdit?: () => void;
}

let lineKeySequence = 0;

function nextLineKey(): string {
  lineKeySequence += 1;
  return `split-line-${lineKeySequence}`;
}

function createBlankLine(defaultCurrency: string): SplitDraftLine {
  return {
    key: nextLineKey(),
    accountId: "",
    currencyCode: defaultCurrency,
    debitText: "",
    creditText: "",
    memo: "",
  };
}

function linesFromEntryDetail(entry: LedgerEntryDetail_Serialize): SplitDraftLine[] {
  return entry.postings.map((posting) => {
    const isDebit = posting.amountMinor > 0;
    const absMinor = isDebit ? BigInt(posting.amountMinor) : BigInt(-posting.amountMinor);
    const formatted = formatMinorBigIntDecimal(absMinor, posting.exponent);

    return {
      key: nextLineKey(),
      accountId: posting.accountId,
      currencyCode: posting.currencyCode,
      debitText: isDebit ? formatted : "",
      creditText: !isDebit ? formatted : "",
      memo: posting.memo,
    };
  });
}

/**
 * Multi-row split journal editor enforcing exact per-currency zero-sum balance
 * via `BigInt` integer scaling and supporting both new entries and edits.
 */
export function SplitJournalComposer({
  accounts,
  currencies,
  currencyByCode,
  tags: tagSuggestions,
  baseCurrency,
  embedded = false,
  editingEntry = null,
  initialDraft = null,
  onDraftConsumed,
  onSwitchToQuick,
  onSaved,
  onCancelEdit,
}: SplitJournalComposerProps) {
  const session = useSessionStore((state) => state.session);
  const pushToast = useUiStore((state) => state.pushToast);

  const [entryDate, setEntryDate] = useState(getTodayIsoDate);
  const [payee, setPayee] = useState("");
  const [description, setDescription] = useState("");
  const [referenceNo, setReferenceNo] = useState("");
  const [entryTags, setEntryTags] = useState<string[]>([]);
  const [lines, setLines] = useState<SplitDraftLine[]>(() => [
    createBlankLine(baseCurrency),
    createBlankLine(baseCurrency),
  ]);
  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const isEditing = Boolean(editingEntry);
  const wasEditingRef = useRef(false);

  useEffect(() => {
    if (editingEntry) {
      wasEditingRef.current = true;
      setEntryDate(editingEntry.entryDate);
      setPayee(editingEntry.payee);
      setDescription(editingEntry.description);
      setReferenceNo(editingEntry.referenceNo);
      setEntryTags(editingEntry.tags.map((t) => t.name));
      const seededLines = linesFromEntryDetail(editingEntry);
      setLines(
        seededLines.length >= 2
          ? seededLines
          : [...seededLines, createBlankLine(baseCurrency)].slice(0, 2),
      );
      setFormError(null);
      return;
    }

    if (wasEditingRef.current) {
      wasEditingRef.current = false;
      setEntryDate(getTodayIsoDate());
      setPayee("");
      setDescription("");
      setReferenceNo("");
      setEntryTags([]);
      setLines([createBlankLine(baseCurrency), createBlankLine(baseCurrency)]);
      setFormError(null);
    }
  }, [editingEntry, baseCurrency]);

  useEffect(() => {
    if (!initialDraft || editingEntry) {
      return;
    }
    setEntryDate(initialDraft.entryDate);
    setPayee(initialDraft.payee);
    setDescription(initialDraft.description);
    setReferenceNo(initialDraft.referenceNo);
    setEntryTags(initialDraft.tags);
    const seeded = initialDraft.lines.map((item) => ({
      key: nextLineKey(),
      accountId: item.accountId,
      currencyCode: item.currencyCode,
      debitText: item.debitText,
      creditText: item.creditText,
      memo: item.memo,
    }));
    setLines(seeded.length >= 2 ? seeded : [...seeded, createBlankLine(baseCurrency)]);
    setFormError(null);
    onDraftConsumed?.();
  }, [initialDraft, editingEntry, baseCurrency, onDraftConsumed]);

  // Include any system accounts referenced by an edited Selinger FX entry so pickers resolve cleanly
  const pickerAccounts = useMemo(() => {
    const existingIds = new Set(accounts.map((account) => account.id));
    const extras: AccountListItem[] = [];
    if (editingEntry) {
      for (const posting of editingEntry.postings) {
        if (!existingIds.has(posting.accountId)) {
          existingIds.add(posting.accountId);
          extras.push({
            id: posting.accountId,
            path: posting.accountPath,
            accountType: posting.accountType,
            currencyCode: posting.currencyCode,
            description: posting.isSystemAccount ? "System FX clearing account" : "",
            isSystem: posting.isSystemAccount,
            isArchived: false,
            createdAt: editingEntry.createdAt,
            balances: [],
            postingCount: 1,
            lastActivityDate: editingEntry.entryDate,
          });
        }
      }
    }
    return extras.length > 0 ? [...accounts, ...extras] : accounts;
  }, [accounts, editingEntry]);

  const accountsById = useMemo(() => {
    const map = new Map<string, AccountListItem>();
    for (const account of pickerAccounts) {
      map.set(account.id, account);
    }
    return map;
  }, [pickerAccounts]);

  const currencyOptions = useMemo(() => toCurrencyComboboxOptions(currencies), [currencies]);

  const deltasResult = useMemo(
    () => computeSplitCurrencyDeltas(lines, currencyByCode),
    [lines, currencyByCode],
  );

  const allLinesComplete = useMemo(
    () =>
      lines.length >= 2 &&
      lines.every((line) => {
        const hasAccount = line.accountId.trim().length > 0;
        const hasCurrency = line.currencyCode.trim().length > 0;
        const hasDebit = line.debitText.trim().length > 0;
        const hasCredit = line.creditText.trim().length > 0;
        return hasAccount && hasCurrency && hasDebit !== hasCredit;
      }),
    [lines],
  );

  const canSubmit =
    deltasResult.allBalanced &&
    !deltasResult.hasParseError &&
    allLinesComplete &&
    isValidIsoDate(entryDate.trim()) &&
    !isSubmitting;

  const updateLine = (key: string, updater: (line: SplitDraftLine) => SplitDraftLine) => {
    setLines((prev) => prev.map((line) => (line.key === key ? updater(line) : line)));
    setFormError(null);
  };

  const handleAddLine = () => {
    const fallbackCurrency = lines[lines.length - 1]?.currencyCode || baseCurrency;
    setLines((prev) => [...prev, createBlankLine(fallbackCurrency)]);
  };

  const handleRemoveLine = (key: string) => {
    if (lines.length <= 2) {
      return;
    }
    setLines((prev) => prev.filter((line) => line.key !== key));
  };

  const submitSplit = async (saveAsDraft: boolean) => {
    if (!canSubmit) {
      return;
    }

    const payloadLines: SplitLineInput_Serialize[] = lines.map((line) => {
      const debit = line.debitText.trim();
      const credit = line.creditText.trim();
      return {
        accountId: line.accountId,
        currencyCode: line.currencyCode,
        debitExpression: debit.length > 0 ? debit : null,
        creditExpression: credit.length > 0 ? credit : null,
        memo: line.memo.trim(),
      };
    });

    setFormError(null);
    setIsSubmitting(true);
    try {
      const trimmedDate = entryDate.trim();
      const trimmedRef = referenceNo.trim();

      if (editingEntry) {
        const result = await commands.updateEntry({
          id: editingEntry.id,
          entryDate: trimmedDate,
          description: description.trim(),
          payee: payee.trim(),
          referenceNo: trimmedRef,
          lines: payloadLines,
          tags: entryTags,
        });

        if (result.status === "error") {
          setFormError(formatFinncaError(result.error));
          return;
        }

        await Promise.all([
          queryClient.invalidateQueries({ queryKey: LEDGER_QUERY_KEY }),
          queryClient.invalidateQueries({ queryKey: ACCOUNTS_QUERY_KEY }),
          queryClient.invalidateQueries({ queryKey: TAGS_QUERY_KEY }),
          queryClient.invalidateQueries({
            queryKey: ledgerEntryQueryKey(session?.vaultId, editingEntry.id),
          }),
        ]);

        pushToast({
          tone: "positive",
          title: "Journal entry updated",
          description: result.data.description || result.data.payee || result.data.entryDate,
        });

        onSaved?.(result.data);
        return;
      }

      const result = await commands.createSplitEntry({
        entryDate: trimmedDate,
        description: description.trim(),
        payee: payee.trim(),
        lines: payloadLines,
        tags: entryTags,
        saveAsDraft,
        referenceNo: trimmedRef.length > 0 ? trimmedRef : null,
        idempotencyKey: null,
      });

      if (result.status === "error") {
        setFormError(formatFinncaError(result.error));
        return;
      }

      await Promise.all([
        queryClient.invalidateQueries({ queryKey: LEDGER_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: ACCOUNTS_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: TAGS_QUERY_KEY }),
      ]);

      pushToast({
        tone: "positive",
        title: saveAsDraft ? "Split draft saved" : "Split entry posted",
        description: result.data.description || result.data.payee || result.data.entryDate,
      });

      setPayee("");
      setDescription("");
      setReferenceNo("");
      setEntryTags([]);
      setLines([createBlankLine(baseCurrency), createBlankLine(baseCurrency)]);
      onSaved?.(result.data);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Failed to save split journal entry.");
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void submitSplit(false);
  };

  const handleFormKeyDown = (event: KeyboardEvent<HTMLFormElement>) => {
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
      event.preventDefault();
      if (canSubmit) {
        void submitSplit(false);
      }
    }
  };

  const gridTemplateClass = embedded
    ? "grid-cols-[minmax(175px,2fr)_98px_104px_104px_minmax(110px,1.2fr)_32px]"
    : "grid-cols-[minmax(200px,2fr)_110px_124px_124px_minmax(130px,1.2fr)_36px]";

  const dateField = (
    <div className={embedded ? "space-y-1" : "space-y-1 lg:col-span-2"}>
      <FieldLabel htmlFor="split-entry-date" required>
        Date
      </FieldLabel>
      <Input
        id="split-entry-date"
        inputSize="sm"
        mono
        value={entryDate}
        onChange={(event) => {
          setEntryDate(event.target.value);
          setFormError(null);
        }}
        placeholder="YYYY-MM-DD"
        disabled={isSubmitting}
      />
    </div>
  );

  const payeeField = (
    <div className={embedded ? "space-y-1" : "space-y-1 lg:col-span-2"}>
      <FieldLabel htmlFor="split-entry-payee">Payee</FieldLabel>
      <Input
        id="split-entry-payee"
        inputSize="sm"
        value={payee}
        onChange={(event) => {
          setPayee(event.target.value);
          setFormError(null);
        }}
        placeholder="Counterparty"
        disabled={isSubmitting}
      />
    </div>
  );

  const descriptionField = (
    <div className={embedded ? "space-y-1" : "space-y-1 lg:col-span-3"}>
      <FieldLabel htmlFor="split-entry-description">Description</FieldLabel>
      <Input
        id="split-entry-description"
        inputSize="sm"
        value={description}
        onChange={(event) => {
          setDescription(event.target.value);
          setFormError(null);
        }}
        placeholder="Journal entry description"
        disabled={isSubmitting}
      />
    </div>
  );

  const referenceField = (
    <div className={embedded ? "space-y-1" : "space-y-1 lg:col-span-2"}>
      <FieldLabel htmlFor="split-entry-reference">Reference #</FieldLabel>
      <Input
        id="split-entry-reference"
        inputSize="sm"
        mono
        value={referenceNo}
        onChange={(event) => {
          setReferenceNo(event.target.value);
          setFormError(null);
        }}
        placeholder="INV-2026-01"
        disabled={isSubmitting}
      />
    </div>
  );

  const tagsField = (
    <div className={embedded ? "space-y-1" : "space-y-1 sm:col-span-2 lg:col-span-3"}>
      <FieldLabel htmlFor="split-entry-tags">Tags</FieldLabel>
      <TagInput
        id="split-entry-tags"
        ariaLabel="Split entry tags"
        value={entryTags}
        onChange={setEntryTags}
        suggestions={tagSuggestions}
        disabled={isSubmitting}
      />
    </div>
  );

  const formContent = (
    <form
      onSubmit={handleSubmit}
      onKeyDown={handleFormKeyDown}
      noValidate
      className={embedded ? "space-y-3" : "space-y-3 p-3"}
    >
      {embedded ? (
        <div className="space-y-2.5">
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-[138px_1fr_1.35fr]">
            {dateField}
            {payeeField}
            {descriptionField}
          </div>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-[180px_1fr]">
            {referenceField}
            {tagsField}
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-12">
          {dateField}
          {payeeField}
          {descriptionField}
          {referenceField}
          {tagsField}
        </div>
      )}

      <div className="overflow-x-auto rounded-xs border border-hairline bg-canvas">
        <div className={embedded ? "min-w-[660px]" : "min-w-[760px]"}>
          <div
            className={`grid ${gridTemplateClass} items-center gap-2 border-b border-hairline bg-elevated px-2.5 py-1.5 font-mono text-[10px] font-medium uppercase tracking-wider text-ink-muted`}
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
                      updateLine(line.key, (prev) => ({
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
                    onValueChange={(nextCode) =>
                      updateLine(line.key, (prev) => ({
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
                      updateLine(line.key, (prev) => ({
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
                      updateLine(line.key, (prev) => ({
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
                      updateLine(line.key, (prev) => ({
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
                    onClick={() => handleRemoveLine(line.key)}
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
            onClick={handleAddLine}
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
            <span className="font-mono text-[11px] text-ink-muted">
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

        <div className="flex items-center gap-2">
          {isEditing ? (
            <>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={onCancelEdit}
                disabled={isSubmitting}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                variant="primary"
                size="sm"
                leftIcon={<Save className="h-3.5 w-3.5" />}
                disabled={!canSubmit}
                loading={isSubmitting}
              >
                Save Changes
              </Button>
            </>
          ) : (
            <>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                leftIcon={<Save className="h-3.5 w-3.5" />}
                disabled={!canSubmit}
                onClick={() => void submitSplit(true)}
              >
                Save Draft
              </Button>
              <Button
                type="submit"
                variant="primary"
                size="sm"
                leftIcon={<Send className="h-3.5 w-3.5" />}
                disabled={!canSubmit}
                loading={isSubmitting}
              >
                Post Entry
              </Button>
            </>
          )}
        </div>
      </div>

      <FieldError>{formError}</FieldError>
    </form>
  );

  if (embedded) {
    return formContent;
  }

  return (
    <Panel className="overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline bg-elevated/60 px-3 py-2">
        <div className="flex items-center gap-2">
          <Layers aria-hidden="true" className="h-3.5 w-3.5 text-accent" />
          <span className="font-mono text-[11px] font-medium uppercase tracking-wider text-ink">
            {isEditing ? "Edit Journal Entry // Split Composer" : "Split Journal Composer"}
          </span>
          <Badge tone="accent" mono size="xs">
            ZERO-SUM PER CCY
          </Badge>
        </div>

        <div className="flex items-center gap-1.5">
          {isEditing ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              leftIcon={<X className="h-3 w-3" />}
              onClick={onCancelEdit}
              disabled={isSubmitting}
            >
              Cancel Edit
            </Button>
          ) : (
            onSwitchToQuick && (
              <Button
                type="button"
                variant="secondary"
                size="xs"
                onClick={onSwitchToQuick}
                disabled={isSubmitting}
              >
                Quick Mode (Shift+J)
              </Button>
            )
          )}
        </div>
      </div>

      {formContent}
    </Panel>
  );
}
