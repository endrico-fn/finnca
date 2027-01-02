import { RotateCcw } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import {
  Badge,
  Button,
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
} from "@/components/ui";
import { ACCOUNTS_QUERY_KEY, RECONCILIATION_QUERY_KEY } from "@/features/accounts/queryKeys";
import { commands, type LedgerEntryDetail } from "@/lib/bindings";
import { getTodayIsoDate, isValidIsoDate } from "@/lib/dates";
import { formatFinncaError } from "@/lib/format";
import { queryClient } from "@/lib/queryClient";
import { REPORTS_QUERY_KEY } from "@/lib/queryKeys";
import { useSessionStore } from "@/stores/sessionStore";
import { useUiStore } from "@/stores/uiStore";
import { LEDGER_QUERY_KEY, ledgerEntryQueryKey } from "./queryKeys";

export interface ReverseEntryDialogProps {
  entry: LedgerEntryDetail | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onReversed?: (reversalEntry: LedgerEntryDetail) => void;
}

export function ReverseEntryDialog({
  entry,
  open,
  onOpenChange,
  onReversed,
}: ReverseEntryDialogProps) {
  const session = useSessionStore((state) => state.session);
  const pushToast = useUiStore((state) => state.pushToast);

  const [reversalDate, setReversalDate] = useState(getTodayIsoDate);
  const [description, setDescription] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const entryId = entry?.id ?? null;

  useEffect(() => {
    if (!open || !entryId) {
      return;
    }
    setReversalDate(getTodayIsoDate());
    setDescription("");
    setError(null);
    setIsSubmitting(false);
  }, [open, entryId]);

  if (!entry) {
    return null;
  }

  const originalSummary = entry.description.trim() || entry.payee.trim() || entry.id;
  const descriptionPlaceholder = `Reversal of: ${originalSummary}`;

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmedDate = reversalDate.trim();
    if (!isValidIsoDate(trimmedDate)) {
      setError("Reversal date must be a valid YYYY-MM-DD calendar date.");
      return;
    }
    if (trimmedDate < entry.entryDate) {
      setError(
        `Reversal date cannot be earlier than the original entry date (${entry.entryDate}).`,
      );
      return;
    }

    setError(null);
    setIsSubmitting(true);
    try {
      const trimmedDescription = description.trim();
      const result = await commands.reverseEntry({
        entryId: entry.id,
        reversalDate: trimmedDate,
        description: trimmedDescription.length > 0 ? trimmedDescription : null,
      });

      if (result.status === "error") {
        setError(formatFinncaError(result.error));
        return;
      }

      await Promise.all([
        queryClient.invalidateQueries({ queryKey: LEDGER_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: ACCOUNTS_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: RECONCILIATION_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: REPORTS_QUERY_KEY }),
        queryClient.invalidateQueries({
          queryKey: ledgerEntryQueryKey(session?.vaultId, entry.id),
        }),
      ]);

      pushToast({
        tone: "positive",
        title: "Storno reversal posted",
        description: result.data.description,
      });

      onReversed?.(result.data);
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to reverse journal entry.");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="md">
        <DialogHeader>
          <DialogTitle>Reverse Journal Entry (Storno)</DialogTitle>
          <DialogDescription>
            Creates a linked mirror entry with negated postings and marks the original entry as
            Reversed without altering audit history.
          </DialogDescription>
        </DialogHeader>

        <form
          onSubmit={(event) => void handleSubmit(event)}
          noValidate
          className="flex min-h-0 flex-auto flex-col"
        >
          <DialogBody className="space-y-4">
            <div className="rounded-xs border border-hairline bg-canvas px-3 py-2.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-caption uppercase tracking-wider text-ink-muted">
                  Original Entry
                </span>
                <div className="flex items-center gap-1.5">
                  <Badge tone="neutral" mono size="xs">
                    {entry.entryDate}
                  </Badge>
                  <Badge tone="neutral" mono size="xs">
                    {entry.postings.length} postings
                  </Badge>
                </div>
              </div>
              <p className="mt-1 truncate font-medium text-ink">{originalSummary}</p>
              {entry.payee.trim().length > 0 && entry.payee.trim() !== originalSummary && (
                <p className="mt-0.5 truncate text-label text-ink-muted">Payee: {entry.payee}</p>
              )}
            </div>

            <div className="space-y-1.5">
              <FieldLabel htmlFor="reverse-entry-date" required hint="YYYY-MM-DD">
                Reversal Date
              </FieldLabel>
              <DateInput
                id="reverse-entry-date"
                value={reversalDate}
                onValueChange={(nextDate) => {
                  setReversalDate(nextDate);
                  setError(null);
                }}
                placeholder="YYYY-MM-DD"
                disabled={isSubmitting}
                containerClassName="w-full"
              />
            </div>

            <div className="space-y-1.5">
              <FieldLabel htmlFor="reverse-entry-description" hint="Optional">
                Description
              </FieldLabel>
              <Input
                id="reverse-entry-description"
                value={description}
                onChange={(event) => {
                  setDescription(event.target.value);
                  setError(null);
                }}
                placeholder={descriptionPlaceholder}
                invalid={Boolean(error)}
                aria-describedby={error ? "reverse-entry-error" : undefined}
                disabled={isSubmitting}
              />
            </div>

            <FieldError id="reverse-entry-error">{error}</FieldError>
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
              variant="danger"
              size="sm"
              leftIcon={<RotateCcw className="h-3.5 w-3.5" />}
              loading={isSubmitting}
            >
              Confirm Reversal
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
