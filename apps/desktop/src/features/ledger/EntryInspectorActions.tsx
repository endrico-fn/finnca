import { CheckCircle2, Copy, Pencil, RotateCcw, Trash2 } from "lucide-react";
import { Button } from "@/components/ui";
import type { LedgerEntryDetail_Serialize } from "@/lib/bindings";

export interface EntryInspectorActionsProps {
  entry: LedgerEntryDetail_Serialize;
  describedBy?: string;
  isEditable: boolean;
  isReversible: boolean;
  isStrictAuditGuarded: boolean;
  isBusy: boolean;
  isPostingDraft: boolean;
  isDeleting: boolean;
  confirmDelete: boolean;
  onPostDraft: () => void;
  onEdit: () => void;
  onDuplicate: () => void;
  onOpenReverseDialog: () => void;
  onRequestDelete: () => void;
  onCancelDelete: () => void;
  onConfirmDelete: () => void;
}

export function EntryInspectorActions({
  entry,
  describedBy,
  isEditable,
  isReversible,
  isStrictAuditGuarded,
  isBusy,
  isPostingDraft,
  isDeleting,
  confirmDelete,
  onPostDraft,
  onEdit,
  onDuplicate,
  onOpenReverseDialog,
  onRequestDelete,
  onCancelDelete,
  onConfirmDelete,
}: EntryInspectorActionsProps) {
  return (
    <section aria-describedby={describedBy} className="space-y-2 pt-1">
      {entry.status === "Draft" && (
        <Button
          type="button"
          variant="primary"
          size="sm"
          className="w-full"
          leftIcon={<CheckCircle2 className="h-3.5 w-3.5" />}
          loading={isPostingDraft}
          disabled={isBusy}
          onClick={onPostDraft}
        >
          Post Draft
        </Button>
      )}

      <div className="grid grid-cols-2 gap-2">
        <Button
          type="button"
          variant="secondary"
          size="sm"
          leftIcon={<Pencil className="h-3.5 w-3.5" />}
          disabled={!isEditable || isBusy}
          title={
            isStrictAuditGuarded
              ? "Strict Audit: use Storno Reversal"
              : !isEditable
                ? "This entry cannot be edited directly"
                : "Edit journal entry"
          }
          onClick={onEdit}
        >
          Edit
        </Button>

        <Button
          type="button"
          variant="secondary"
          size="sm"
          leftIcon={<Copy className="h-3.5 w-3.5" />}
          disabled={isBusy}
          onClick={onDuplicate}
        >
          Duplicate
        </Button>

        <Button
          type="button"
          variant="secondary"
          size="sm"
          leftIcon={<RotateCcw className="h-3.5 w-3.5" />}
          disabled={!isReversible || isBusy}
          title={
            !isReversible
              ? "Only un-reversed Posted entries can be reversed"
              : "Create linked storno reversal"
          }
          onClick={onOpenReverseDialog}
        >
          Reverse (Storno)
        </Button>

        <Button
          type="button"
          variant="danger"
          size="sm"
          leftIcon={<Trash2 className="h-3.5 w-3.5" />}
          disabled={!isEditable || isBusy}
          title={
            isStrictAuditGuarded
              ? "Strict Audit: use Storno Reversal"
              : !isEditable
                ? "This entry cannot be deleted"
                : "Delete journal entry"
          }
          onClick={onRequestDelete}
        >
          Delete
        </Button>
      </div>

      {confirmDelete && isEditable && (
        <div className="rounded-xs border border-negative-border bg-negative-subtle p-2.5 text-xs">
          <p className="font-medium text-negative">
            Permanently delete this entry and all postings?
          </p>
          <div className="mt-2 flex items-center justify-end gap-2">
            <Button
              type="button"
              variant="secondary"
              size="xs"
              disabled={isDeleting}
              onClick={onCancelDelete}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="danger"
              size="xs"
              loading={isDeleting}
              onClick={onConfirmDelete}
            >
              Confirm Delete
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
