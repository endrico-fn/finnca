import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import {
  AccountPathPicker,
  Button,
  Combobox,
  DateInput,
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  FieldError,
  FieldLabel,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Tabs,
  TabsList,
  TabsTrigger,
  TagInput,
  ToggleSwitch,
} from "@/components/ui";
import { QUICK_ENTRY_KIND_ACCOUNT_TYPES } from "@/features/ledger/QuickInputBar";
import { TAGS_QUERY_KEY } from "@/features/ledger/queryKeys";
import {
  type AccountListItem,
  type CurrencyDef,
  commands,
  type QuickEntryKind,
  type RecurrenceFrequency,
  type ScheduledEntryItem,
  type TagItem,
} from "@/lib/bindings";
import { cn } from "@/lib/cn";
import { toCurrencyComboboxOptions } from "@/lib/currencies";
import { getTodayIsoDate, isValidIsoDate } from "@/lib/dates";
import { formatFinncaError, formatMinorMoney } from "@/lib/format";
import { queryClient } from "@/lib/queryClient";
import { useUiStore } from "@/stores/uiStore";
import { PLANNING_QUERY_KEY } from "./queryKeys";

export interface ScheduledModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  editingScheduled?: ScheduledEntryItem | null;
  initialNextDueDate?: string | null;
  accounts: readonly AccountListItem[];
  currencies: readonly CurrencyDef[];
  tags: readonly TagItem[];
  baseCurrency: string;
  onSaved?: (item: ScheduledEntryItem) => void;
}

const FREQUENCY_OPTIONS: ReadonlyArray<{ value: RecurrenceFrequency; label: string }> = [
  { value: "Daily", label: "Daily" },
  { value: "Weekly", label: "Weekly" },
  { value: "BiWeekly", label: "Bi-Weekly (14d)" },
  { value: "Monthly", label: "Monthly" },
  { value: "Quarterly", label: "Quarterly" },
  { value: "Yearly", label: "Yearly" },
];

const EXPRESSION_OPERATOR_RE = /[+\-*/()]/;
const EVAL_DEBOUNCE_MS = 120;

export function ScheduledModal({
  open,
  onOpenChange,
  editingScheduled = null,
  initialNextDueDate = null,
  accounts,
  currencies,
  tags: tagSuggestions,
  baseCurrency,
  onSaved,
}: ScheduledModalProps) {
  const pushToast = useUiStore((state) => state.pushToast);
  const evalSeqRef = useRef(0);

  const [title, setTitle] = useState("");
  const [frequency, setFrequency] = useState<RecurrenceFrequency>("Monthly");
  const [nextDueDate, setNextDueDate] = useState(getTodayIsoDate);
  const [anchorDayText, setAnchorDayText] = useState("");
  const [endDate, setEndDate] = useState("");
  const [kind, setKind] = useState<QuickEntryKind>("Expense");
  const [payee, setPayee] = useState("");
  const [description, setDescription] = useState("");
  const [fromAccountId, setFromAccountId] = useState("");
  const [toAccountId, setToAccountId] = useState("");
  const [amountExpression, setAmountExpression] = useState("");
  const [currencyOverride, setCurrencyOverride] = useState<string | null>(null);
  const [entryTags, setEntryTags] = useState<string[]>([]);
  const [autoPost, setAutoPost] = useState(false);
  const [isActive, setIsActive] = useState(true);
  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [evalPreview, setEvalPreview] = useState<{
    formatted: string;
    error: string | null;
  } | null>(null);

  const accountsById = useMemo(() => {
    const map = new Map<string, AccountListItem>();
    for (const account of accounts) {
      map.set(account.id, account);
    }
    return map;
  }, [accounts]);

  const currencyByCode = useMemo(() => {
    const map = new Map<string, CurrencyDef>();
    for (const currency of currencies) {
      map.set(currency.code, currency);
    }
    return map;
  }, [currencies]);

  const currencyOptions = useMemo(() => toCurrencyComboboxOptions(currencies), [currencies]);

  useEffect(() => {
    if (!open) {
      return;
    }
    if (editingScheduled) {
      setTitle(editingScheduled.title);
      setFrequency(editingScheduled.frequency);
      setNextDueDate(editingScheduled.nextDueDate);
      setAnchorDayText(
        editingScheduled.anchorDay !== null ? String(editingScheduled.anchorDay) : "",
      );
      setEndDate(editingScheduled.endDate ?? "");
      setKind(editingScheduled.template.kind);
      setPayee(editingScheduled.template.payee);
      setDescription(editingScheduled.template.description);
      setFromAccountId(editingScheduled.template.fromAccountId);
      setToAccountId(editingScheduled.template.toAccountId);
      setAmountExpression(editingScheduled.template.amountExpression);
      setCurrencyOverride(editingScheduled.template.currencyCode ?? null);
      setEntryTags(editingScheduled.template.tags);
      setAutoPost(editingScheduled.autoPost);
      setIsActive(editingScheduled.isActive);
    } else {
      setTitle("");
      setFrequency("Monthly");
      setNextDueDate(initialNextDueDate ?? getTodayIsoDate());
      setAnchorDayText("");
      setEndDate("");
      setKind("Expense");
      setPayee("");
      setDescription("");
      setFromAccountId("");
      setToAccountId("");
      setAmountExpression("");
      setCurrencyOverride(null);
      setEntryTags([]);
      setAutoPost(false);
      setIsActive(true);
    }
    setFormError(null);
    setEvalPreview(null);
  }, [open, editingScheduled, initialNextDueDate]);

  const fromAccount = fromAccountId ? accountsById.get(fromAccountId) : undefined;
  const toAccount = toAccountId ? accountsById.get(toAccountId) : undefined;
  const fromCurrencyCode = fromAccount?.currencyCode ?? null;
  const toCurrencyCode = toAccount?.currencyCode ?? null;
  const hasCurrencyMismatch =
    fromCurrencyCode !== null && toCurrencyCode !== null && fromCurrencyCode !== toCurrencyCode;
  const lockedCurrencyCode = hasCurrencyMismatch
    ? fromCurrencyCode
    : (fromCurrencyCode ?? toCurrencyCode);
  const isCurrencyLocked = lockedCurrencyCode !== null;
  const resolvedCurrencyCode = lockedCurrencyCode ?? currencyOverride ?? baseCurrency;
  const currencyMismatchMessage = hasCurrencyMismatch
    ? `Scheduled entries require matching account currencies (${fromCurrencyCode} ≠ ${toCurrencyCode}).`
    : null;
  const resolvedCurrency = currencyByCode.get(resolvedCurrencyCode);
  const resolvedExponent = resolvedCurrency?.exponent ?? 2;
  const resolvedSymbol = resolvedCurrency?.symbol ?? resolvedCurrencyCode;

  useEffect(() => {
    const trimmed = amountExpression.trim();
    if (!open || trimmed.length === 0 || !EXPRESSION_OPERATOR_RE.test(trimmed)) {
      evalSeqRef.current += 1;
      setEvalPreview(null);
      return;
    }

    const requestId = ++evalSeqRef.current;
    const timer = window.setTimeout(() => {
      void commands
        .evaluateAmountExpression(trimmed, resolvedExponent)
        .then((result) => {
          if (requestId !== evalSeqRef.current) {
            return;
          }
          if (result.status === "ok") {
            setEvalPreview({
              formatted: formatMinorMoney(
                result.data.amountMinor,
                resolvedExponent,
                resolvedSymbol,
              ),
              error: null,
            });
          } else {
            setEvalPreview({
              formatted: "",
              error: formatFinncaError(result.error),
            });
          }
        })
        .catch(() => {
          if (requestId === evalSeqRef.current) {
            setEvalPreview(null);
          }
        });
    }, EVAL_DEBOUNCE_MS);

    return () => {
      window.clearTimeout(timer);
    };
  }, [open, amountExpression, resolvedExponent, resolvedSymbol]);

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
      setCurrencyOverride(null);
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmedTitle = title.trim();
    const trimmedDueDate = nextDueDate.trim();
    const trimmedAmount = amountExpression.trim();

    if (trimmedTitle.length === 0) {
      setFormError("Schedule title is required.");
      return;
    }
    if (!isValidIsoDate(trimmedDueDate)) {
      setFormError("Next due date must be a valid YYYY-MM-DD calendar date.");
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
    if (currencyMismatchMessage) {
      setFormError(currencyMismatchMessage);
      return;
    }
    if (trimmedAmount.length === 0) {
      setFormError("Enter a positive amount or arithmetic expression.");
      return;
    }
    const trimmedEndDate = endDate.trim();
    if (trimmedEndDate.length > 0) {
      if (!isValidIsoDate(trimmedEndDate)) {
        setFormError("End date must be a valid YYYY-MM-DD calendar date.");
        return;
      }
      if (trimmedEndDate < trimmedDueDate) {
        setFormError("End date cannot be earlier than the next due date.");
        return;
      }
    }
    const supportsAnchorDay =
      frequency === "Monthly" || frequency === "Quarterly" || frequency === "Yearly";
    let parsedAnchorDay: number | null = null;
    if (supportsAnchorDay && anchorDayText.trim().length > 0) {
      const parsed = Number(anchorDayText.trim());
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 31) {
        setFormError("Anchor day must be an integer between 1 and 31.");
        return;
      }
      parsedAnchorDay = parsed;
    }

    setFormError(null);
    setIsSubmitting(true);
    try {
      const result = await commands.upsertScheduled({
        id: editingScheduled?.id ?? null,
        title: trimmedTitle,
        frequency,
        nextDueDate: trimmedDueDate,
        template: {
          kind,
          payee: payee.trim(),
          description: description.trim(),
          fromAccountId,
          toAccountId,
          amountExpression: trimmedAmount,
          currencyCode: resolvedCurrencyCode,
          tags: entryTags,
        },
        autoPost,
        isActive,
        anchorDay: parsedAnchorDay,
        endDate: trimmedEndDate.length > 0 ? trimmedEndDate : null,
      });

      if (result.status === "error") {
        setFormError(formatFinncaError(result.error));
        return;
      }

      await Promise.all([
        queryClient.invalidateQueries({ queryKey: PLANNING_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: TAGS_QUERY_KEY }),
      ]);

      pushToast({
        tone: "positive",
        title: editingScheduled ? "Schedule updated" : "Schedule created",
        description: `${result.data.title} · Next due ${result.data.nextDueDate}`,
      });

      onSaved?.(result.data);
      onOpenChange(false);
    } catch (error) {
      setFormError(error instanceof Error ? error.message : "Failed to save scheduled entry.");
    } finally {
      setIsSubmitting(false);
    }
  };

  const kindTypes = QUICK_ENTRY_KIND_ACCOUNT_TYPES[kind];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="lg" className="max-h-[90vh] flex flex-col overflow-hidden">
        <DialogHeader>
          <DialogTitle>
            {editingScheduled ? "Edit Scheduled Entry" : "New Scheduled Entry"}
          </DialogTitle>
          <DialogDescription>
            Configure a recurring quick-entry template with due date tracking and 1-click posting.
          </DialogDescription>
        </DialogHeader>

        <form
          onSubmit={(event) => void handleSubmit(event)}
          noValidate
          className="flex min-h-0 flex-1 flex-col"
        >
          <DialogBody className="space-y-4 overflow-y-auto">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
              <div className="space-y-1.5 sm:col-span-6">
                <FieldLabel htmlFor="scheduled-title" required>
                  Schedule Title
                </FieldLabel>
                <Input
                  id="scheduled-title"
                  value={title}
                  onChange={(event) => {
                    setTitle(event.target.value);
                    setFormError(null);
                  }}
                  placeholder="Office Lease / Cloud Retainer"
                  disabled={isSubmitting}
                />
              </div>

              <div className="space-y-1.5 sm:col-span-3">
                <FieldLabel htmlFor="scheduled-frequency" required>
                  Frequency
                </FieldLabel>
                <Select
                  value={frequency}
                  onValueChange={(value) => setFrequency(value as RecurrenceFrequency)}
                  disabled={isSubmitting}
                >
                  <SelectTrigger id="scheduled-frequency" aria-label="Recurrence Frequency">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {FREQUENCY_OPTIONS.map((item) => (
                      <SelectItem key={item.value} value={item.value}>
                        {item.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5 sm:col-span-3">
                <FieldLabel htmlFor="scheduled-next-due" required>
                  Next Due Date
                </FieldLabel>
                <DateInput
                  id="scheduled-next-due"
                  value={nextDueDate}
                  onValueChange={(next) => {
                    setNextDueDate(next);
                    setFormError(null);
                  }}
                  placeholder="YYYY-MM-DD"
                  disabled={isSubmitting}
                />
              </div>

              <div className="space-y-1.5 sm:col-span-6">
                <FieldLabel htmlFor="scheduled-end-date" hint="Optional stop date">
                  End Date
                </FieldLabel>
                <DateInput
                  id="scheduled-end-date"
                  value={endDate}
                  onValueChange={(next) => {
                    setEndDate(next);
                    setFormError(null);
                  }}
                  placeholder="YYYY-MM-DD (never ends if blank)"
                  disabled={isSubmitting}
                />
              </div>

              <div className="space-y-1.5 sm:col-span-6">
                <FieldLabel
                  htmlFor="scheduled-anchor-day"
                  hint="1..31 (Monthly/Quarterly/Yearly EOM clamping)"
                >
                  Anchor Day of Month
                </FieldLabel>
                <Input
                  id="scheduled-anchor-day"
                  mono
                  value={anchorDayText}
                  onChange={(event) => {
                    setAnchorDayText(event.target.value);
                    setFormError(null);
                  }}
                  placeholder={
                    frequency === "Monthly" || frequency === "Quarterly" || frequency === "Yearly"
                      ? "e.g. 31 (auto-clamps Feb/Apr)"
                      : "Not applicable for Daily / Weekly"
                  }
                  disabled={
                    isSubmitting ||
                    (frequency !== "Monthly" && frequency !== "Quarterly" && frequency !== "Yearly")
                  }
                />
              </div>
            </div>

            <div className="space-y-3 rounded-xs border border-hairline bg-canvas/60 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-mono text-[10px] font-medium uppercase tracking-wider text-ink-muted">
                  Entry Template
                </span>
                <Tabs value={kind} onValueChange={handleKindChange}>
                  <TabsList variant="segmented" aria-label="Scheduled entry kind">
                    <TabsTrigger value="Expense">Expense</TabsTrigger>
                    <TabsTrigger value="Income">Income</TabsTrigger>
                    <TabsTrigger value="Transfer">Transfer</TabsTrigger>
                  </TabsList>
                </Tabs>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <FieldLabel htmlFor="scheduled-from-account" required>
                    From Account
                  </FieldLabel>
                  <AccountPathPicker
                    id="scheduled-from-account"
                    ariaLabel="Scheduled From Account"
                    accounts={accounts}
                    allowedTypes={kindTypes.from}
                    excludeAccountIds={toAccountId ? [toAccountId] : undefined}
                    value={fromAccountId}
                    onValueChange={(nextId) => {
                      const nextAcct = accountsById.get(nextId);
                      setFromAccountId(nextId);
                      if (nextAcct?.currencyCode) {
                        setCurrencyOverride(null);
                      }
                      setFormError(null);
                    }}
                    placeholder="Select source account..."
                    disabled={isSubmitting}
                  />
                </div>

                <div className="space-y-1.5">
                  <FieldLabel htmlFor="scheduled-to-account" required>
                    To Account
                  </FieldLabel>
                  <AccountPathPicker
                    id="scheduled-to-account"
                    ariaLabel="Scheduled To Account"
                    accounts={accounts}
                    allowedTypes={kindTypes.to}
                    excludeAccountIds={fromAccountId ? [fromAccountId] : undefined}
                    value={toAccountId}
                    onValueChange={(nextId) => {
                      const nextAcct = accountsById.get(nextId);
                      setToAccountId(nextId);
                      if (nextAcct?.currencyCode) {
                        setCurrencyOverride(null);
                      }
                      setFormError(null);
                    }}
                    placeholder="Select destination account..."
                    disabled={isSubmitting}
                  />
                </div>
              </div>

              <FieldError>{currencyMismatchMessage}</FieldError>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
                <div className="space-y-1.5 sm:col-span-4">
                  <FieldLabel htmlFor="scheduled-payee">Payee</FieldLabel>
                  <Input
                    id="scheduled-payee"
                    value={payee}
                    onChange={(event) => setPayee(event.target.value)}
                    placeholder="Counterparty"
                    disabled={isSubmitting}
                  />
                </div>

                <div className="space-y-1.5 sm:col-span-8">
                  <FieldLabel htmlFor="scheduled-description">Description</FieldLabel>
                  <Input
                    id="scheduled-description"
                    value={description}
                    onChange={(event) => setDescription(event.target.value)}
                    placeholder="Journal entry description"
                    disabled={isSubmitting}
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
                <div className="space-y-1.5 sm:col-span-5">
                  <FieldLabel
                    htmlFor="scheduled-amount-expression"
                    required
                    hint="Supports + - * /"
                  >
                    Amount
                  </FieldLabel>
                  <Input
                    id="scheduled-amount-expression"
                    mono
                    value={amountExpression}
                    onChange={(event) => {
                      setAmountExpression(event.target.value);
                      setFormError(null);
                    }}
                    placeholder="1250.00"
                    disabled={isSubmitting}
                  />
                  {evalPreview && (
                    <p
                      className={cn(
                        "font-mono text-[10px]",
                        evalPreview.error ? "text-negative" : "text-accent",
                      )}
                    >
                      {evalPreview.error ? evalPreview.error : `= ${evalPreview.formatted}`}
                    </p>
                  )}
                </div>

                <div className="space-y-1.5 sm:col-span-3">
                  <FieldLabel htmlFor="scheduled-currency">Currency</FieldLabel>
                  <Combobox
                    id="scheduled-currency"
                    ariaLabel="Scheduled Currency"
                    options={currencyOptions}
                    value={resolvedCurrencyCode}
                    onValueChange={(value) => setCurrencyOverride(value)}
                    disabled={isSubmitting || isCurrencyLocked}
                  />
                </div>

                <div className="space-y-1.5 sm:col-span-4">
                  <FieldLabel htmlFor="scheduled-tags">Tags</FieldLabel>
                  <TagInput
                    id="scheduled-tags"
                    ariaLabel="Scheduled entry tags"
                    value={entryTags}
                    onChange={setEntryTags}
                    suggestions={tagSuggestions}
                    disabled={isSubmitting}
                  />
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <FieldLabel htmlFor="scheduled-auto-post" hint="Flagged for unlock prompt">
                  Auto-Post Prompt
                </FieldLabel>
                <ToggleSwitch
                  id="scheduled-auto-post"
                  label="Auto-Post Prompt"
                  checked={autoPost}
                  onChange={setAutoPost}
                  disabled={isSubmitting}
                />
              </div>

              <div className="space-y-1.5">
                <FieldLabel htmlFor="scheduled-active">Schedule State</FieldLabel>
                <ToggleSwitch
                  id="scheduled-active"
                  label="Schedule Active"
                  checked={isActive}
                  onChange={setIsActive}
                  onLabel="Active"
                  offLabel="Paused"
                  disabled={isSubmitting}
                />
              </div>
            </div>

            <FieldError>{formError !== currencyMismatchMessage ? formError : null}</FieldError>
          </DialogBody>

          <DialogFooter>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => onOpenChange(false)}
              disabled={isSubmitting}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              size="sm"
              loading={isSubmitting}
              disabled={hasCurrencyMismatch}
            >
              {editingScheduled ? "Save Schedule" : "Create Schedule"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
