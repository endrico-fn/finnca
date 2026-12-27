import {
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
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  ToggleSwitch,
} from "@/components/ui";
import type {
  AccountListItem,
  CurrencyDef,
  RecurrenceFrequency,
  ScheduledEntryItem,
  TagItem,
} from "@/lib/bindings";
import { ScheduledTemplateSection } from "./ScheduledTemplateSection";
import { useScheduledForm } from "./useScheduledForm";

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
  const form = useScheduledForm({
    open,
    onOpenChange,
    editingScheduled,
    initialNextDueDate,
    accounts,
    currencies,
    baseCurrency,
    onSaved,
  });
  const {
    title,
    frequency,
    nextDueDate,
    anchorDayText,
    endDate,
    isSubmitting,
    formError,
    supportsAnchorDay,
    currencyMismatchMessage,
    hasCurrencyMismatch,
  } = form;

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
          onSubmit={(event) => void form.handleSubmit(event)}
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
                    form.setTitle(event.target.value);
                    form.clearFormError();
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
                  onValueChange={(value) => form.setFrequency(value as RecurrenceFrequency)}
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
                    form.setNextDueDate(next);
                    form.clearFormError();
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
                    form.setEndDate(next);
                    form.clearFormError();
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
                    form.setAnchorDayText(event.target.value);
                    form.clearFormError();
                  }}
                  placeholder={
                    supportsAnchorDay
                      ? "e.g. 31 (auto-clamps Feb/Apr)"
                      : "Not applicable for Daily / Weekly"
                  }
                  disabled={isSubmitting || !supportsAnchorDay}
                />
              </div>
            </div>

            <ScheduledTemplateSection
              form={form}
              accounts={accounts}
              tagSuggestions={tagSuggestions}
            />

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <FieldLabel htmlFor="scheduled-auto-post" hint="Posts due entries on unlock">
                  Auto-Post When Due
                </FieldLabel>
                <ToggleSwitch
                  id="scheduled-auto-post"
                  label="Auto-Post When Due"
                  checked={form.autoPost}
                  onChange={form.setAutoPost}
                  disabled={isSubmitting}
                />
              </div>

              <div className="space-y-1.5">
                <FieldLabel htmlFor="scheduled-active">Schedule State</FieldLabel>
                <ToggleSwitch
                  id="scheduled-active"
                  label="Schedule Active"
                  checked={form.isActive}
                  onChange={form.setIsActive}
                  onLabel="Active"
                  offLabel="Paused"
                  disabled={isSubmitting}
                />
              </div>
            </div>

            <FieldError id="scheduled-form-error">
              {formError !== currencyMismatchMessage ? formError : null}
            </FieldError>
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
