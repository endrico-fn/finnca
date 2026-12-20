import { useMutation } from "@tanstack/react-query";
import { GitMerge, Hash, Pencil, Trash2 } from "lucide-react";
import { useState } from "react";
import {
  AlertBanner,
  Badge,
  Button,
  ConfirmDialog,
  FieldError,
  Input,
  LoadingState,
  Panel,
  PanelBody,
  PanelHeader,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui";
import { LEDGER_QUERY_KEY } from "@/features/ledger/queryKeys";
import { useVaultTags } from "@/hooks/useVaultQueries";
import { commands, type TagItem } from "@/lib/bindings";
import { formatFinncaError } from "@/lib/format";
import { queryClient } from "@/lib/queryClient";
import { REPORTS_QUERY_KEY, RULES_QUERY_KEY, TAGS_QUERY_KEY } from "@/lib/queryKeys";
import { useUiStore } from "@/stores/uiStore";

const COLOR_TOKENS = ["accent", "info", "warning", "negative", "neutral"] as const;

export function TagManagerPanel() {
  const pushToast = useUiStore((state) => state.pushToast);
  const tagsQuery = useVaultTags();
  const tags = tagsQuery.data ?? [];

  const [editingTag, setEditingTag] = useState<TagItem | null>(null);
  const [editName, setEditName] = useState("");
  const [editColor, setEditColor] = useState<string>("neutral");
  const [editError, setEditError] = useState<string | null>(null);

  const [mergingTag, setMergingTag] = useState<TagItem | null>(null);
  const [mergeTargetId, setMergeTargetId] = useState<string>("");

  const [confirmDeleteTag, setConfirmDeleteTag] = useState<TagItem | null>(null);

  const invalidateTagConsumers = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: TAGS_QUERY_KEY }),
      queryClient.invalidateQueries({ queryKey: LEDGER_QUERY_KEY }),
      queryClient.invalidateQueries({ queryKey: RULES_QUERY_KEY }),
      queryClient.invalidateQueries({ queryKey: REPORTS_QUERY_KEY }),
    ]);
  };

  const updateMutation = useMutation({
    mutationFn: async (params: { tagId: string; name: string; colorToken: string | null }) => {
      const result = await commands.updateTag(params.tagId, params.name, params.colorToken);
      if (result.status === "error") {
        throw new Error(formatFinncaError(result.error));
      }
      return result.data;
    },
    onSuccess: async (updated) => {
      await invalidateTagConsumers();
      setEditingTag(null);
      setEditName("");
      setEditError(null);
      pushToast({
        tone: "positive",
        title: "Tag updated",
        description: `#${updated.name}`,
      });
    },
    onError: (err) => {
      setEditError(err instanceof Error ? err.message : "Failed to update tag.");
    },
  });

  const mergeMutation = useMutation({
    mutationFn: async (params: { sourceId: string; targetId: string }) => {
      const result = await commands.mergeTags(params.sourceId, params.targetId);
      if (result.status === "error") {
        throw new Error(formatFinncaError(result.error));
      }
    },
    onSuccess: async () => {
      await invalidateTagConsumers();
      const targetName = tags.find((t) => t.id === mergeTargetId)?.name ?? "target tag";
      setMergingTag(null);
      setMergeTargetId("");
      pushToast({
        tone: "positive",
        title: "Tags merged",
        description: `Migrated entries and rules into #${targetName}.`,
      });
    },
    onError: (err) => {
      pushToast({
        tone: "negative",
        title: "Merge failed",
        description: err instanceof Error ? err.message : "Failed to merge tags.",
      });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (tagId: string) => {
      const result = await commands.deleteTag(tagId);
      if (result.status === "error") {
        throw new Error(formatFinncaError(result.error));
      }
    },
    onSuccess: async () => {
      await invalidateTagConsumers();
      setConfirmDeleteTag(null);
      pushToast({
        tone: "positive",
        title: "Tag deleted",
        description: "Removed tag from journal entries and automation rules.",
      });
    },
    onError: (err) => {
      pushToast({
        tone: "negative",
        title: "Delete failed",
        description: err instanceof Error ? err.message : "Failed to delete tag.",
      });
    },
  });

  return (
    <Panel>
      <PanelHeader
        title="Tag Taxonomy Manager"
        description="Rename, recolor, merge duplicate tags into canonical labels, or delete unused tags."
        actions={
          <Badge tone="neutral" mono size="xs">
            {tags.length} {tags.length === 1 ? "tag" : "tags"}
          </Badge>
        }
      />
      <PanelBody compact>
        {tagsQuery.isError ? (
          <AlertBanner tone="negative" onRetry={() => void tagsQuery.refetch()}>
            {tagsQuery.error instanceof Error ? tagsQuery.error.message : "Failed to load tags."}
          </AlertBanner>
        ) : tagsQuery.isLoading ? (
          <LoadingState label="Loading tags..." />
        ) : tags.length === 0 ? (
          <div className="py-8 text-center text-xs text-ink-muted">
            No tags have been assigned to journal entries or automation rules yet.
          </div>
        ) : (
          <div className="divide-y divide-hairline">
            {tags.map((tag) => {
              const isEditingThis = editingTag?.id === tag.id;
              const isMergingThis = mergingTag?.id === tag.id;
              const otherTags = tags.filter((candidate) => candidate.id !== tag.id);
              const badgeTone = (
                COLOR_TOKENS.includes(tag.colorToken as (typeof COLOR_TOKENS)[number])
                  ? tag.colorToken
                  : "neutral"
              ) as (typeof COLOR_TOKENS)[number];

              return (
                <div key={tag.id} className="space-y-2 py-2.5 px-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Hash aria-hidden="true" className="h-3.5 w-3.5 text-ink-subtle" />
                      <Badge tone={badgeTone} mono size="xs">
                        #{tag.name}
                      </Badge>
                    </div>

                    <div className="flex items-center gap-1">
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        leftIcon={<Pencil className="h-3 w-3" />}
                        onClick={() => {
                          setMergingTag(null);
                          if (isEditingThis) {
                            setEditingTag(null);
                          } else {
                            setEditingTag(tag);
                            setEditName(tag.name);
                            setEditColor(tag.colorToken || "neutral");
                            setEditError(null);
                          }
                        }}
                      >
                        Rename
                      </Button>
                      {otherTags.length > 0 && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          leftIcon={<GitMerge className="h-3 w-3" />}
                          onClick={() => {
                            setEditingTag(null);
                            if (isMergingThis) {
                              setMergingTag(null);
                            } else {
                              setMergingTag(tag);
                              setMergeTargetId(otherTags[0]?.id ?? "");
                            }
                          }}
                        >
                          Merge
                        </Button>
                      )}
                      <Button
                        type="button"
                        variant="icon"
                        size="xs"
                        aria-label={`Delete tag ${tag.name}`}
                        onClick={() => setConfirmDeleteTag(tag)}
                        className="hover:text-negative"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </div>

                  {isEditingThis && (
                    <form
                      onSubmit={(event) => {
                        event.preventDefault();
                        const trimmed = editName.trim();
                        if (!trimmed) {
                          setEditError("Tag name is required.");
                          return;
                        }
                        updateMutation.mutate({
                          tagId: tag.id,
                          name: trimmed,
                          colorToken: editColor,
                        });
                      }}
                      className="flex flex-wrap items-center gap-2 rounded-xs border border-hairline bg-canvas p-2.5"
                    >
                      <Input
                        aria-label={`Rename tag ${tag.name}`}
                        inputSize="sm"
                        value={editName}
                        onChange={(event) => {
                          setEditName(event.target.value);
                          setEditError(null);
                        }}
                        containerClassName="flex-1 min-w-[160px]"
                      />
                      <Select value={editColor} onValueChange={setEditColor}>
                        <SelectTrigger aria-label="Tag color token" className="h-7 w-28 text-xs">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {COLOR_TOKENS.map((tone) => (
                            <SelectItem key={tone} value={tone}>
                              {tone}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <Button
                        type="submit"
                        variant="primary"
                        size="xs"
                        loading={updateMutation.isPending}
                      >
                        Save
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        onClick={() => setEditingTag(null)}
                      >
                        Cancel
                      </Button>
                      {editError && (
                        <div className="w-full">
                          <FieldError>{editError}</FieldError>
                        </div>
                      )}
                    </form>
                  )}

                  {isMergingThis && (
                    <div className="flex flex-wrap items-center gap-2 rounded-xs border border-hairline bg-canvas p-2.5">
                      <span className="text-[11px] text-ink-muted">Merge into:</span>
                      <Select value={mergeTargetId} onValueChange={setMergeTargetId}>
                        <SelectTrigger aria-label="Merge target tag" className="h-7 w-48 text-xs">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {otherTags.map((candidate) => (
                            <SelectItem key={candidate.id} value={candidate.id}>
                              #{candidate.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <Button
                        type="button"
                        variant="primary"
                        size="xs"
                        disabled={!mergeTargetId}
                        loading={mergeMutation.isPending}
                        onClick={() =>
                          mergeMutation.mutate({ sourceId: tag.id, targetId: mergeTargetId })
                        }
                      >
                        Confirm Merge
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        onClick={() => setMergingTag(null)}
                      >
                        Cancel
                      </Button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </PanelBody>

      <ConfirmDialog
        open={Boolean(confirmDeleteTag)}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            setConfirmDeleteTag(null);
          }
        }}
        title="Delete Tag"
        description={
          confirmDeleteTag
            ? `Permanently delete #${confirmDeleteTag.name}? Existing journal entries will keep their ledger lines without this tag.`
            : ""
        }
        loading={deleteMutation.isPending}
        onConfirm={() => {
          if (confirmDeleteTag) {
            deleteMutation.mutate(confirmDeleteTag.id);
          }
        }}
      />
    </Panel>
  );
}
