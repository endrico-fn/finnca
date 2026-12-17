import { ArrowRightLeft, Layers, Save, Send } from "lucide-react";
import {
  type FormEvent,
  type KeyboardEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AccountPathPicker,
  Badge,
  Button,
  Combobox,
  FieldError,
  FieldLabel,
  Input,
  Panel,
  Tabs,
  TabsList,
  TabsTrigger,
  TagInput,
} from "@/components/ui";
import { getTodayIsoDate, isValidIsoDate } from "@/features/accounts/accountMeta";
import { ACCOUNTS_QUERY_KEY } from "@/features/accounts/queryKeys";
import {
  type AccountListItem,
  type AccountType,
  type CurrencyDef,
  commands,
  type LedgerEntryDetail_Serialize,
  type QuickEntryKind,
  type TagItem,
} from "@/lib/bindings";
import { toCurrencyComboboxOptions } from "@/lib/currencies";
import { formatFinncaError, formatMinorMoney } from "@/lib/format";
import { queryClient } from "@/lib/queryClient";
import { useUiStore } from "@/stores/uiStore";
import { LEDGER_QUERY_KEY, TAGS_QUERY_KEY } from "./queryKeys";

export interface QuickDraftSeed {
  nonce: number;
  kind: QuickEntryKind;
  entryDate: string;
  payee: string;
  description: string;
  fromAccountId: string;
  toAccountId: string;
  amountExpression: string;
  currencyCode: string | null;
  targetAmountExpression: string;
  fxRateDecimal: string;
  tags: string[];
}

export interface QuickInputBarProps {
  accounts: readonly AccountListItem[];
  currencies: readonly CurrencyDef[];
  currencyByCode: ReadonlyMap<string, CurrencyDef>;
  tags: readonly TagItem[];
  baseCurrency: string;
  embedded?: boolean;
  focusNonce?: number;
  initialDraft?: QuickDraftSeed | null;
  onDraftConsumed?: () => void;
  onSwitchToSplit?: () => void;
  onSaved?: (entry: LedgerEntryDetail_Serialize) => void;
}

export const QUICK_ENTRY_KIND_ACCOUNT_TYPES: Record<
  QuickEntryKind,
  { from: readonly AccountType[]; to: readonly AccountType[] }
> = {
  Expense: {
    from: ["Asset", "Liability"],
    to: ["Expense"],
  },
  Income: {
    from: ["Income"],
    to: ["Asset", "Liability"],
  },
  Transfer: {
    from: ["Asset", "Liability", "Equity"],
    to: ["Asset", "Liability", "Equity"],
  },
};

const EXPRESSION_OPERATOR_RE = /[+\-*/()]/;
const EVAL_DEBOUNCE_MS = 120;

/**
 * Compact docked double-entry quick capture bar supporting Expense, Income, and
 * Transfer modes, Rust-evaluated math expressions, multi-currency overrides, and
 * automatic inline Selinger FX conversion fields.
 */
export function QuickInputBar({
  accounts,
  currencies,
  currencyByCode,
  tags: tagSuggestions,
  baseCurrency,
  embedded = false,
  focusNonce = 0,
  initialDraft = null,
  onDraftConsumed,
  onSwitchToSplit,
  onSaved,
}: QuickInputBarProps) {
  const pushToast = useUiStore((state) => state.pushToast);
  const payeeInputRef = useRef<HTMLInputElement>(null);
  const evalSeqRef = useRef(0);

  const [kind, setKind] = useState<QuickEntryKind>("Expense");
  const [entryDate, setEntryDate] = useState(getTodayIsoDate);
  const [payee, setPayee] = useState("");
  const [description, setDescription] = useState("");
  const [fromAccountId, setFromAccountId] = useState("");
  const [toAccountId, setToAccountId] = useState("");
  const [amountExpression, setAmountExpression] = useState("");
  const [currencyOverride, setCurrencyOverride] = useState<string | null>(null);
  const [targetAmountExpression, setTargetAmountExpression] = useState("");
  const [fxRateDecimal, setFxRateDecimal] = useState("");
  const [entryTags, setEntryTags] = useState<string[]>([]);
  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const [evalPreview, setEvalPreview] = useState<{
    formatted: string;
    error: string | null;
  } | null>(null);

  useEffect(() => {
    if (focusNonce > 0) {
      payeeInputRef.current?.focus();
    }
  }, [focusNonce]);

  useEffect(() => {
    if (!initialDraft) {
      return;
    }
    setKind(initialDraft.kind);
    setEntryDate(initialDraft.entryDate);
    setPayee(initialDraft.payee);
    setDescription(initialDraft.description);
    setFromAccountId(initialDraft.fromAccountId);
    setToAccountId(initialDraft.toAccountId);
    setAmountExpression(initialDraft.amountExpression);
    setCurrencyOverride(initialDraft.currencyCode);
    setTargetAmountExpression(initialDraft.targetAmountExpression);
    setFxRateDecimal(initialDraft.fxRateDecimal);
    setEntryTags(initialDraft.tags);
    setFormError(null);
    onDraftConsumed?.();
  }, [initialDraft, onDraftConsumed]);

  const accountsById = useMemo(() => {
    const map = new Map<string, AccountListItem>();
    for (const account of accounts) {
      map.set(account.id, account);
    }
    return map;
  }, [accounts]);

  const fromAccount = fromAccountId ? accountsById.get(fromAccountId) : undefined;
  const toAccount = toAccountId ? accountsById.get(toAccountId) : undefined;

  const isFromCurrencyLocked = Boolean(fromAccount?.currencyCode);
  const resolvedSourceCurrency =
    fromAccount?.currencyCode ?? currencyOverride ?? toAccount?.currencyCode ?? baseCurrency;
  const resolvedTargetCurrency = toAccount?.currencyCode ?? resolvedSourceCurrency;

  const sourceCurrencyDef = currencyByCode.get(resolvedSourceCurrency);
  const sourceExponent = sourceCurrencyDef?.exponent ?? 2;
  const sourceSymbol = sourceCurrencyDef?.symbol ?? resolvedSourceCurrency;

  const isCrossCurrency = Boolean(
    fromAccount && toAccount && resolvedSourceCurrency !== resolvedTargetCurrency,
  );

  const currencyOptions = useMemo(() => toCurrencyComboboxOptions(currencies), [currencies]);

  useEffect(() => {
    const trimmed = amountExpression.trim();
    if (trimmed.length === 0 || !EXPRESSION_OPERATOR_RE.test(trimmed)) {
      evalSeqRef.current += 1;
      setEvalPreview(null);
      return;
    }

    const requestId = ++evalSeqRef.current;
    const timer = window.setTimeout(() => {
      void commands
        .evaluateAmountExpression(trimmed, sourceExponent)
        .then((result) => {
          if (requestId !== evalSeqRef.current) {
            return;
          }
          if (result.status === "ok") {
            setEvalPreview({
              formatted: formatMinorMoney(result.data.amountMinor, sourceExponent, sourceSymbol),
              error: null,
            });
          } else {
            setEvalPreview({
              formatted: "",
              error: formatFinncaError(result.error),
            });
          }
        })
        .catch((err: unknown) => {
          if (requestId !== evalSeqRef.current) {
            return;
          }
          setEvalPreview({
            formatted: "",
            error: err instanceof Error ? err.message : "Invalid expression.",
          });
        });
    }, EVAL_DEBOUNCE_MS);

    return () => {
      window.clearTimeout(timer);
    };
  }, [amountExpression, sourceExponent, sourceSymbol]);

  const handleKindChange = (nextKindValue: string) => {
    const nextKind = nextKindValue as QuickEntryKind;
    setKind(nextKind);
    setFormError(null);

    const allowed = QUICK_ENTRY_KIND_ACCOUNT_TYPES[nextKind];
    if (fromAccount && !allowed.from.includes(fromAccount.accountType)) {
      setFromAccountId("");
      setCurrencyOverride(null);
    }
    if (toAccount && !allowed.to.includes(toAccount.accountType)) {
      setToAccountId("");
    }
  };

  const resetTransientFields = useCallback(() => {
    setPayee("");
    setDescription("");
    setAmountExpression("");
    setTargetAmountExpression("");
    setFxRateDecimal("");
    setEntryTags([]);
    setEvalPreview(null);
    setFormError(null);
  }, []);

  const submitQuickEntry = useCallback(
    async (saveAsDraft: boolean) => {
      const trimmedDate = entryDate.trim();
      const trimmedAmount = amountExpression.trim();

      if (!isValidIsoDate(trimmedDate)) {
        setFormError("Date must be a valid YYYY-MM-DD calendar date.");
        return;
      }
      if (!fromAccountId || !toAccountId) {
        setFormError("Select both From and To accounts.");
        return;
      }
      if (fromAccountId === toAccountId) {
        setFormError("From and To accounts must be different.");
        return;
      }
      if (trimmedAmount.length === 0) {
        setFormError("Enter an amount or arithmetic expression.");
        return;
      }

      const trimmedTarget = targetAmountExpression.trim();
      const trimmedFxRate = fxRateDecimal.trim();
      if (isCrossCurrency && trimmedTarget.length === 0 && trimmedFxRate.length === 0) {
        setFormError(
          `Cross-currency entry (${resolvedSourceCurrency} → ${resolvedTargetCurrency}) requires Target Amount or FX Rate.`,
        );
        return;
      }

      setFormError(null);
      setIsSubmitting(true);
      try {
        const result = await commands.createQuickEntry({
          kind,
          entryDate: trimmedDate,
          description: description.trim(),
          payee: payee.trim(),
          fromAccountId,
          toAccountId,
          amountExpression: trimmedAmount,
          currencyCode: isFromCurrencyLocked ? null : resolvedSourceCurrency,
          targetAmountExpression:
            isCrossCurrency && trimmedTarget.length > 0 ? trimmedTarget : null,
          fxRateDecimal:
            isCrossCurrency && trimmedTarget.length === 0 && trimmedFxRate.length > 0
              ? trimmedFxRate
              : null,
          tags: entryTags,
          saveAsDraft,
          referenceNo: null,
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
          title: saveAsDraft ? "Draft entry saved" : "Journal entry posted",
          description: result.data.description || result.data.payee || result.data.entryDate,
        });

        resetTransientFields();
        onSaved?.(result.data);
      } catch (err) {
        setFormError(err instanceof Error ? err.message : "Failed to save journal entry.");
      } finally {
        setIsSubmitting(false);
      }
    },
    [
      amountExpression,
      description,
      entryDate,
      entryTags,
      fromAccountId,
      fxRateDecimal,
      isCrossCurrency,
      isFromCurrencyLocked,
      kind,
      onSaved,
      payee,
      pushToast,
      resetTransientFields,
      resolvedSourceCurrency,
      resolvedTargetCurrency,
      targetAmountExpression,
      toAccountId,
    ],
  );

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void submitQuickEntry(false);
  };

  const handleFormKeyDown = (event: KeyboardEvent<HTMLFormElement>) => {
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
      event.preventDefault();
      if (!isSubmitting) {
        void submitQuickEntry(false);
      }
    }
  };

  const kindTypes = QUICK_ENTRY_KIND_ACCOUNT_TYPES[kind];

  const kindTabs = (
    <Tabs value={kind} onValueChange={handleKindChange}>
      <TabsList variant="segmented" aria-label="Quick entry kind">
        <TabsTrigger value="Expense">Expense</TabsTrigger>
        <TabsTrigger value="Income">Income</TabsTrigger>
        <TabsTrigger value="Transfer">Transfer</TabsTrigger>
      </TabsList>
    </Tabs>
  );

  const dateField = (
    <div className={embedded ? "space-y-1" : "space-y-1 lg:col-span-2"}>
      <FieldLabel htmlFor="quick-entry-date" required>
        Date
      </FieldLabel>
      <Input
        id="quick-entry-date"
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
      <FieldLabel htmlFor="quick-entry-payee">Payee</FieldLabel>
      <Input
        ref={payeeInputRef}
        id="quick-entry-payee"
        inputSize="sm"
        value={payee}
        onChange={(event) => {
          setPayee(event.target.value);
          setFormError(null);
        }}
        placeholder="Merchant or counterparty"
        disabled={isSubmitting}
      />
    </div>
  );

  const descriptionField = (
    <div className={embedded ? "space-y-1" : "space-y-1 sm:col-span-2 lg:col-span-2"}>
      <FieldLabel htmlFor="quick-entry-description">Description</FieldLabel>
      <Input
        id="quick-entry-description"
        inputSize="sm"
        value={description}
        onChange={(event) => {
          setDescription(event.target.value);
          setFormError(null);
        }}
        placeholder="Memo or purpose"
        disabled={isSubmitting}
      />
    </div>
  );

  const fromAccountField = (
    <div className={embedded ? "space-y-1" : "space-y-1 lg:col-span-3"}>
      <FieldLabel htmlFor="quick-entry-from" required>
        From
      </FieldLabel>
      <AccountPathPicker
        id="quick-entry-from"
        ariaLabel="From account"
        accounts={accounts}
        value={fromAccountId}
        onValueChange={(nextId) => {
          setFromAccountId(nextId);
          const nextAcc = accountsById.get(nextId);
          if (nextAcc?.currencyCode) {
            setCurrencyOverride(null);
          }
          setFormError(null);
        }}
        allowedTypes={kindTypes.from}
        excludeAccountIds={toAccountId ? [toAccountId] : undefined}
        placeholder="Select source account..."
        disabled={isSubmitting}
        className="h-7 text-xs"
      />
    </div>
  );

  const toAccountField = (
    <div className={embedded ? "space-y-1" : "space-y-1 lg:col-span-3"}>
      <FieldLabel htmlFor="quick-entry-to" required>
        To
      </FieldLabel>
      <AccountPathPicker
        id="quick-entry-to"
        ariaLabel="To account"
        accounts={accounts}
        value={toAccountId}
        onValueChange={(nextId) => {
          setToAccountId(nextId);
          setFormError(null);
        }}
        allowedTypes={kindTypes.to}
        excludeAccountIds={fromAccountId ? [fromAccountId] : undefined}
        placeholder="Select destination account..."
        disabled={isSubmitting}
        className="h-7 text-xs"
      />
    </div>
  );

  const amountField = (
    <div className={embedded ? "space-y-1" : "space-y-1 lg:col-span-3"}>
      <FieldLabel
        htmlFor="quick-entry-amount"
        required
        hint={
          evalPreview && !evalPreview.error ? (
            <Badge tone="accent" mono size="xs">
              = {evalPreview.formatted}
            </Badge>
          ) : (
            "Expr OK"
          )
        }
      >
        Amount
      </FieldLabel>
      <Input
        id="quick-entry-amount"
        inputSize="sm"
        mono
        value={amountExpression}
        onChange={(event) => {
          setAmountExpression(event.target.value);
          setFormError(null);
        }}
        placeholder="e.g. 45000 + 12500"
        disabled={isSubmitting}
      />
      {evalPreview?.error && <p className="text-[11px] text-negative">{evalPreview.error}</p>}
    </div>
  );

  const currencyField = (
    <div className={embedded ? "space-y-1" : "space-y-1 lg:col-span-2"}>
      <FieldLabel
        htmlFor="quick-entry-currency"
        hint={isFromCurrencyLocked ? "Locked" : "Selectable"}
      >
        Currency
      </FieldLabel>
      <Combobox
        id="quick-entry-currency"
        ariaLabel="Source currency"
        options={currencyOptions}
        value={resolvedSourceCurrency}
        onValueChange={(nextCode) => {
          setCurrencyOverride(nextCode);
          setFormError(null);
        }}
        disabled={isSubmitting || isFromCurrencyLocked}
        className="h-7 text-xs"
      />
    </div>
  );

  const tagsField = (
    <div className={embedded ? "space-y-1" : "space-y-1 sm:col-span-2 lg:col-span-4"}>
      <FieldLabel htmlFor="quick-entry-tags">Tags</FieldLabel>
      <TagInput
        id="quick-entry-tags"
        ariaLabel="Entry tags"
        value={entryTags}
        onChange={setEntryTags}
        suggestions={tagSuggestions}
        disabled={isSubmitting}
      />
    </div>
  );

  const actionButtons = (
    <>
      <Button
        type="button"
        variant="secondary"
        size="sm"
        leftIcon={<Save className="h-3.5 w-3.5" />}
        disabled={isSubmitting}
        onClick={() => void submitQuickEntry(true)}
      >
        Save Draft
      </Button>
      <Button
        type="submit"
        variant="primary"
        size="sm"
        leftIcon={<Send className="h-3.5 w-3.5" />}
        loading={isSubmitting}
      >
        Post (Ctrl+Enter)
      </Button>
    </>
  );

  const fxClearingPanel = isCrossCurrency && (
    <div className="space-y-2.5 rounded-xs border border-info-border bg-canvas px-3 py-2.5">
      <div className="flex items-center gap-2">
        <ArrowRightLeft aria-hidden="true" className="h-3.5 w-3.5 text-info" />
        <Badge tone="info" mono size="xs">
          FX Clearing: {resolvedSourceCurrency} → {resolvedTargetCurrency}
        </Badge>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <FieldLabel htmlFor="quick-entry-target-amount">
            Target Amount ({resolvedTargetCurrency})
          </FieldLabel>
          <Input
            id="quick-entry-target-amount"
            inputSize="sm"
            mono
            value={targetAmountExpression}
            onChange={(event) => {
              const val = event.target.value;
              setTargetAmountExpression(val);
              if (val.trim().length > 0) {
                setFxRateDecimal("");
              }
              setFormError(null);
            }}
            placeholder={`Amount in ${resolvedTargetCurrency}`}
            disabled={isSubmitting}
          />
        </div>

        <div className="space-y-1">
          <FieldLabel htmlFor="quick-entry-fx-rate">
            FX Rate (1 {resolvedSourceCurrency} = ? {resolvedTargetCurrency})
          </FieldLabel>
          <Input
            id="quick-entry-fx-rate"
            inputSize="sm"
            mono
            value={fxRateDecimal}
            onChange={(event) => {
              const val = event.target.value;
              setFxRateDecimal(val);
              if (val.trim().length > 0) {
                setTargetAmountExpression("");
              }
              setFormError(null);
            }}
            placeholder="e.g. 16000"
            disabled={isSubmitting}
          />
        </div>
      </div>
    </div>
  );

  const formContent = embedded ? (
    <form onSubmit={handleSubmit} onKeyDown={handleFormKeyDown} noValidate className="space-y-3.5">
      <div className="flex items-center justify-between gap-2">
        {kindTabs}
        <span className="font-mono text-[10px] uppercase tracking-wider text-ink-muted">
          {kind === "Expense"
            ? "Asset / Liability → Expense"
            : kind === "Income"
              ? "Income → Asset / Liability"
              : "Account → Account"}
        </span>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-[152px_1fr]">
        {dateField}
        {payeeField}
      </div>

      {descriptionField}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {fromAccountField}
        {toAccountField}
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_200px]">
        {amountField}
        {currencyField}
      </div>

      {fxClearingPanel}

      {tagsField}

      <FieldError>{formError}</FieldError>

      <div className="flex items-center justify-end gap-2 border-t border-hairline pt-3">
        {actionButtons}
      </div>
    </form>
  ) : (
    <form
      onSubmit={handleSubmit}
      onKeyDown={handleFormKeyDown}
      noValidate
      className="space-y-3 p-3"
    >
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-12">
        {dateField}
        {payeeField}
        {descriptionField}
        {fromAccountField}
        {toAccountField}
      </div>

      <div className="grid grid-cols-1 items-start gap-2.5 sm:grid-cols-2 lg:grid-cols-12">
        {amountField}
        {currencyField}
        {tagsField}
        <div className="flex items-end justify-end gap-2 pt-5 sm:col-span-2 lg:col-span-3">
          {actionButtons}
        </div>
      </div>

      {fxClearingPanel}

      <FieldError>{formError}</FieldError>
    </form>
  );

  if (embedded) {
    return formContent;
  }

  return (
    <Panel className="overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline bg-elevated/60 px-3 py-2">
        <div className="flex items-center gap-2.5">
          {kindTabs}

          <span className="hidden font-mono text-[10px] uppercase tracking-wider text-ink-muted md:inline">
            QUICK ENTRY
          </span>
        </div>

        {onSwitchToSplit && (
          <Button
            type="button"
            variant="secondary"
            size="xs"
            leftIcon={<Layers className="h-3 w-3 text-accent" />}
            onClick={onSwitchToSplit}
            disabled={isSubmitting}
          >
            Split Mode (Shift+J)
          </Button>
        )}
      </div>

      {formContent}
    </Panel>
  );
}
