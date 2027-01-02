import { Tags } from "lucide-react";
import { AnimatePresence, m } from "motion/react";
import { useState } from "react";
import { Badge, Button, TagInput } from "@/components/ui";
import type { TagItem } from "@/lib/bindings";
import { FINNCA_EASE_ENTER } from "@/lib/motion";

export interface LedgerBulkActionBarProps {
  selectedCount: number;
  selectedDraftCount: number;
  isBulkMutating: boolean;
  tagSuggestions: readonly TagItem[];
  onClearSelection: () => void;
  onBulkReconcile: (targetState: "Cleared" | "Uncleared") => Promise<void>;
  onBulkPostDrafts?: () => Promise<void>;
  onBulkTagEntries?: (tagNames: string[], replaceExisting: boolean) => Promise<void>;
}

export function LedgerBulkActionBar({
  selectedCount,
  selectedDraftCount,
  isBulkMutating,
  tagSuggestions,
  onClearSelection,
  onBulkReconcile,
  onBulkPostDrafts,
  onBulkTagEntries,
}: LedgerBulkActionBarProps) {
  const [bulkTagOpen, setBulkTagOpen] = useState(false);
  const [bulkTags, setBulkTags] = useState<string[]>([]);
  const [replaceBulkTags, setReplaceBulkTags] = useState(false);

  return (
    <AnimatePresence initial={false}>
      {selectedCount > 0 && (
        <m.section
          key="ledger-bulk-action-bar"
          aria-label="Bulk ledger actions"
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 6 }}
          transition={{ duration: 0.14, ease: FINNCA_EASE_ENTER }}
          className="shrink-0 overflow-hidden border-t border-accent-border bg-elevated"
        >
          <div className="flex flex-col gap-2 px-3.5 py-2">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Badge tone="accent" mono size="xs">
                  {selectedCount} selected
                </Badge>
                <span className="text-label text-ink-muted">
                  Bulk-post drafts, apply tags, or update statement clearing state
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {selectedDraftCount > 0 && onBulkPostDrafts && (
                  <Button
                    type="button"
                    variant="primary"
                    size="xs"
                    loading={isBulkMutating}
                    onClick={() => void onBulkPostDrafts()}
                  >
                    Post Drafts ({selectedDraftCount})
                  </Button>
                )}
                {onBulkTagEntries && (
                  <Button
                    type="button"
                    variant={bulkTagOpen ? "primary" : "secondary"}
                    size="xs"
                    leftIcon={<Tags className="h-3 w-3" />}
                    disabled={isBulkMutating}
                    onClick={() => setBulkTagOpen((prev) => !prev)}
                  >
                    Tag Selected
                  </Button>
                )}
                <Button
                  type="button"
                  variant="secondary"
                  size="xs"
                  loading={isBulkMutating}
                  onClick={() => void onBulkReconcile("Cleared")}
                >
                  Mark Cleared
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  size="xs"
                  loading={isBulkMutating}
                  onClick={() => void onBulkReconcile("Uncleared")}
                >
                  Mark Uncleared
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  disabled={isBulkMutating}
                  onClick={() => {
                    setBulkTagOpen(false);
                    setBulkTags([]);
                    onClearSelection();
                  }}
                >
                  Clear Selection
                </Button>
              </div>
            </div>

            {bulkTagOpen && onBulkTagEntries && (
              <div className="flex flex-wrap items-center gap-2 border-t border-hairline pt-2">
                <div className="min-w-[220px] flex-1">
                  <TagInput
                    id="bulk-ledger-tags"
                    ariaLabel="Bulk entry tags"
                    value={bulkTags}
                    onChange={setBulkTags}
                    suggestions={tagSuggestions}
                    placeholder="Add #tags to apply..."
                    disabled={isBulkMutating}
                  />
                </div>
                <label className="inline-flex min-h-6 cursor-pointer items-center gap-1.5 text-label text-ink-secondary">
                  <input
                    type="checkbox"
                    checked={replaceBulkTags}
                    onChange={(event) => setReplaceBulkTags(event.target.checked)}
                    disabled={isBulkMutating}
                    className="h-4 w-4 rounded-xs border-hairline-strong bg-surface accent-accent"
                  />
                  <span>Replace existing</span>
                </label>
                <Button
                  type="button"
                  variant="primary"
                  size="xs"
                  disabled={bulkTags.length === 0 && !replaceBulkTags}
                  loading={isBulkMutating}
                  onClick={async () => {
                    await onBulkTagEntries(bulkTags, replaceBulkTags);
                    setBulkTags([]);
                    setBulkTagOpen(false);
                  }}
                >
                  Apply Tags
                </Button>
              </div>
            )}
          </div>
        </m.section>
      )}
    </AnimatePresence>
  );
}
