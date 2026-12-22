import { useMutation, useQuery } from "@tanstack/react-query";
import { Edit3, Plus, Sparkles, Trash2 } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import {
  AccountPathDisplay,
  AccountPathPicker,
  Badge,
  Button,
  ConfirmDialog,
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
  Panel,
  PanelBody,
  PanelHeader,
  Status,
  TagInput,
  ToggleSwitch,
} from "@/components/ui";
import { accountListQueryKey } from "@/features/accounts/queryKeys";
import { TAGS_QUERY_KEY, tagsQueryKey } from "@/features/ledger/queryKeys";
import { type AutomationRuleItem, commands, type RuleMatchField } from "@/lib/bindings";
import { cn } from "@/lib/cn";
import { formatFinncaError } from "@/lib/format";
import { queryClient } from "@/lib/queryClient";
import { useSessionStore } from "@/stores/sessionStore";
import { useUiStore } from "@/stores/uiStore";
import { RULES_QUERY_KEY, rulesListQueryKey } from "./queryKeys";

const I32_MIN = -2_147_483_648;
const I32_MAX = 2_147_483_647;

const MATCH_FIELD_OPTIONS: ReadonlyArray<{
  value: RuleMatchField;
  label: string;
  hint: string;
}> = [
  { value: "Payee", label: "Payee", hint: "Merchant / counterparty" },
  { value: "Description", label: "Description", hint: "Memo / narrative" },
  { value: "Any", label: "Any", hint: "Payee or description" },
];

export function AutomationRulesPanel() {
  const session = useSessionStore((state) => state.session);
  const pushToast = useUiStore((state) => state.pushToast);
  const vaultId = session?.vaultId;

  const [modalOpen, setModalOpen] = useState(false);
  const [editingRule, setEditingRule] = useState<AutomationRuleItem | null>(null);
  const [confirmDeleteRule, setConfirmDeleteRule] = useState<AutomationRuleItem | null>(null);
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);

  const [name, setName] = useState("");
  const [priorityText, setPriorityText] = useState("10");
  const [matchField, setMatchField] = useState<RuleMatchField>("Any");
  const [matchPattern, setMatchPattern] = useState("");
  const [targetAccountId, setTargetAccountId] = useState("");
  const [tagNames, setTagNames] = useState<string[]>([]);
  const [isActive, setIsActive] = useState(true);
  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const rulesQuery = useQuery({
    queryKey: rulesListQueryKey(vaultId),
    enabled: Boolean(session),
    queryFn: async () => {
      const result = await commands.listRules();
      if (result.status === "error") {
        throw new Error(formatFinncaError(result.error));
      }
      return result.data;
    },
  });

  const accountsQuery = useQuery({
    queryKey: accountListQueryKey(vaultId, false, false),
    enabled: Boolean(session),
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
  });

  const tagsQuery = useQuery({
    queryKey: tagsQueryKey(vaultId),
    enabled: Boolean(session),
    queryFn: async () => {
      const result = await commands.listTags();
      if (result.status === "error") {
        throw new Error(formatFinncaError(result.error));
      }
      return result.data;
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (ruleId: string) => {
      const result = await commands.deleteRule(ruleId);
      if (result.status === "error") {
        throw new Error(formatFinncaError(result.error));
      }
    },
    onMutate: (ruleId) => setPendingDeleteId(ruleId),
    onSettled: () => setPendingDeleteId(null),
    onSuccess: async () => {
      setConfirmDeleteRule(null);
      await queryClient.invalidateQueries({ queryKey: RULES_QUERY_KEY });
      pushToast({
        tone: "positive",
        title: "Automation rule deleted",
        description: "The categorization rule was removed.",
      });
    },
    onError: (error) => {
      pushToast({
        tone: "negative",
        title: "Failed to delete rule",
        description: error instanceof Error ? error.message : "Delete failed.",
      });
    },
  });

  useEffect(() => {
    if (!modalOpen) {
      return;
    }
    if (editingRule) {
      setName(editingRule.name);
      setPriorityText(String(editingRule.priority));
      setMatchField(editingRule.matchField);
      setMatchPattern(editingRule.matchPattern);
      setTargetAccountId(editingRule.targetAccountId);
      setTagNames(editingRule.tagNames);
      setIsActive(editingRule.isActive);
    } else {
      setName("");
      setPriorityText("10");
      setMatchField("Any");
      setMatchPattern("");
      setTargetAccountId("");
      setTagNames([]);
      setIsActive(true);
    }
    setFormError(null);
  }, [modalOpen, editingRule]);

  const handleSaveRule = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmedName = name.trim();
    const trimmedPattern = matchPattern.trim();
    const trimmedPriority = priorityText.trim();
    const parsedPriority = trimmedPriority.length > 0 ? Number(trimmedPriority) : Number.NaN;

    if (trimmedName.length === 0) {
      setFormError("Rule name is required.");
      return;
    }
    if (!Number.isInteger(parsedPriority) || parsedPriority < I32_MIN || parsedPriority > I32_MAX) {
      setFormError(`Priority must be a whole integer between ${I32_MIN} and ${I32_MAX}.`);
      return;
    }
    if (trimmedPattern.length === 0) {
      setFormError("Match pattern is required (substring or regex).");
      return;
    }
    if (!targetAccountId) {
      setFormError("Select a target counterparty account.");
      return;
    }

    setFormError(null);
    setIsSubmitting(true);
    try {
      const result = await commands.upsertRule({
        id: editingRule?.id ?? null,
        name: trimmedName,
        priority: parsedPriority,
        matchField,
        matchPattern: trimmedPattern,
        targetAccountId,
        tagNames,
        isActive,
      });

      if (result.status === "error") {
        setFormError(formatFinncaError(result.error));
        return;
      }

      await Promise.all([
        queryClient.invalidateQueries({ queryKey: RULES_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: TAGS_QUERY_KEY }),
      ]);

      pushToast({
        tone: "positive",
        title: editingRule ? "Rule updated" : "Rule created",
        description: `${result.data.name} → ${result.data.targetAccountPath}`,
      });

      setModalOpen(false);
      setEditingRule(null);
    } catch (error) {
      setFormError(error instanceof Error ? error.message : "Failed to save automation rule.");
    } finally {
      setIsSubmitting(false);
    }
  };

  const rules = rulesQuery.data ?? [];
  const accounts = accountsQuery.data ?? [];
  const tags = tagsQuery.data ?? [];

  return (
    <div className="space-y-[var(--space-section-gap)]">
      <Panel>
        <PanelHeader
          title="Payee & Description Automation Rules"
          description="Highest-priority matching rule assigns the suggested account and tags during bank statement imports."
          actions={
            <Button
              type="button"
              variant="primary"
              size="sm"
              leftIcon={<Plus className="h-3.5 w-3.5" />}
              onClick={() => {
                setEditingRule(null);
                setModalOpen(true);
              }}
            >
              New Rule
            </Button>
          }
        />
        <PanelBody compact>
          {rulesQuery.isError ? (
            <div
              role="alert"
              className="flex items-center justify-between gap-3 rounded-xs border border-negative-border bg-negative-subtle px-3 py-2 text-xs text-negative"
            >
              <span>
                {rulesQuery.error instanceof Error
                  ? rulesQuery.error.message
                  : "Failed to load automation rules."}
              </span>
              <Button size="xs" variant="secondary" onClick={() => void rulesQuery.refetch()}>
                Retry
              </Button>
            </div>
          ) : rulesQuery.isLoading ? (
            <div className="py-10 text-center font-mono text-xs text-ink-muted">
              Loading automation rules...
            </div>
          ) : rules.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-10 text-center">
              <Sparkles
                aria-hidden="true"
                className="mb-2.5 h-5 w-5 text-accent"
                strokeWidth={1.5}
              />
              <p className="text-xs font-medium text-ink">No automation rules configured</p>
              <p className="mt-1 max-w-md text-label text-ink-muted">
                Match merchant patterns like <span className="font-mono">aws|cloudflare</span> or{" "}
                <span className="font-mono">starbucks</span> to categorize imported entries
                automatically.
              </p>
              <Button
                type="button"
                variant="primary"
                size="sm"
                className="mt-4"
                leftIcon={<Plus className="h-3.5 w-3.5" />}
                onClick={() => {
                  setEditingRule(null);
                  setModalOpen(true);
                }}
              >
                Create First Rule
              </Button>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[740px] border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-hairline font-mono text-caption uppercase tracking-wider text-ink-muted">
                    <th className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] font-medium">
                      Priority
                    </th>
                    <th className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] font-medium">
                      Rule
                    </th>
                    <th className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] font-medium">
                      Pattern
                    </th>
                    <th className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] font-medium">
                      Target Account & Tags
                    </th>
                    <th className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right font-medium">
                      Actions
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-hairline">
                  {rules.map((rule) => (
                    <tr
                      key={rule.id}
                      className={cn("hover:bg-hover/40", !rule.isActive && "opacity-65")}
                    >
                      <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)]">
                        <Badge tone="accent" mono size="xs">
                          P{rule.priority}
                        </Badge>
                      </td>
                      <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)]">
                        <div className="flex items-center gap-2">
                          <span className="font-medium text-ink">{rule.name}</span>
                          <Status
                            tone={rule.isActive ? "positive" : "neutral"}
                            label={rule.isActive ? "Active" : "Paused"}
                          />
                        </div>
                      </td>
                      <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)]">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge tone="neutral" size="xs">
                            {rule.matchField}
                          </Badge>
                          <code className="rounded-xs border border-hairline bg-canvas px-1.5 py-0.5 font-mono text-label text-ink-secondary">
                            {rule.matchPattern}
                          </code>
                        </div>
                      </td>
                      <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)]">
                        <div className="space-y-1">
                          <AccountPathDisplay path={rule.targetAccountPath} compact />
                          {rule.tagNames.length > 0 && (
                            <div className="flex flex-wrap items-center gap-1">
                              {rule.tagNames.map((tag) => (
                                <Badge key={tag} tone="info" mono size="xs">
                                  #{tag}
                                </Badge>
                              ))}
                            </div>
                          )}
                        </div>
                      </td>
                      <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right">
                        <div className="inline-flex items-center gap-1">
                          <Button
                            type="button"
                            variant="icon"
                            size="xs"
                            aria-label={`Edit rule ${rule.name}`}
                            onClick={() => {
                              setEditingRule(rule);
                              setModalOpen(true);
                            }}
                          >
                            <Edit3 className="h-3.5 w-3.5" />
                          </Button>
                          <Button
                            type="button"
                            variant="icon"
                            size="xs"
                            aria-label={`Delete rule ${rule.name}`}
                            loading={pendingDeleteId === rule.id}
                            onClick={() => setConfirmDeleteRule(rule)}
                            className="hover:text-negative"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </PanelBody>
      </Panel>

      <Dialog
        open={modalOpen}
        onOpenChange={(nextOpen) => {
          setModalOpen(nextOpen);
          if (!nextOpen) {
            setEditingRule(null);
          }
        }}
      >
        <DialogContent size="lg">
          <DialogHeader>
            <DialogTitle>
              {editingRule ? "Edit Automation Rule" : "New Automation Rule"}
            </DialogTitle>
            <DialogDescription>
              Higher priority rules evaluate first using case-insensitive bounded regex matching.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={(event) => void handleSaveRule(event)} noValidate>
            <DialogBody className="space-y-[var(--space-section-gap)]">
              <div className="grid grid-cols-1 gap-[var(--space-section-gap)] sm:grid-cols-12">
                <div className="space-y-1.5 sm:col-span-8">
                  <FieldLabel htmlFor="rule-name" required>
                    Rule Name
                  </FieldLabel>
                  <Input
                    id="rule-name"
                    value={name}
                    onChange={(event) => {
                      setName(event.target.value);
                      setFormError(null);
                    }}
                    placeholder="Cloud Infrastructure Vendors"
                    disabled={isSubmitting}
                  />
                </div>

                <div className="space-y-1.5 sm:col-span-4">
                  <FieldLabel htmlFor="rule-priority" required>
                    Priority
                  </FieldLabel>
                  <Input
                    id="rule-priority"
                    type="text"
                    inputMode="numeric"
                    mono
                    value={priorityText}
                    onChange={(event) => {
                      setPriorityText(event.target.value);
                      setFormError(null);
                    }}
                    disabled={isSubmitting}
                  />
                  <p className="text-caption text-ink-muted">Higher priority runs first.</p>
                </div>
              </div>

              <div className="space-y-1.5">
                <FieldLabel required>Match Field</FieldLabel>
                <div
                  role="radiogroup"
                  aria-label="Rule match field"
                  className="grid grid-cols-3 gap-1.5"
                >
                  {MATCH_FIELD_OPTIONS.map((option) => {
                    const selected = matchField === option.value;
                    return (
                      <label
                        key={option.value}
                        className={cn(
                          "flex flex-col items-start rounded-xs border px-2.5 py-2 text-left transition-colors cursor-pointer",
                          selected
                            ? "border-accent bg-accent-subtle text-ink"
                            : "border-hairline-strong bg-canvas text-ink-secondary hover:border-ink-subtle hover:bg-hover hover:text-ink",
                          isSubmitting && "pointer-events-none opacity-50",
                        )}
                      >
                        <input
                          type="radio"
                          name="rule-match-field"
                          value={option.value}
                          checked={selected}
                          disabled={isSubmitting}
                          onChange={() => setMatchField(option.value)}
                          className="sr-only"
                        />
                        <span className="text-label font-medium">{option.label}</span>
                        <span className="mt-0.5 text-caption text-ink-muted">{option.hint}</span>
                      </label>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-1.5">
                <FieldLabel htmlFor="rule-pattern" required hint="Substring or regex">
                  Match Pattern
                </FieldLabel>
                <Input
                  id="rule-pattern"
                  mono
                  value={matchPattern}
                  onChange={(event) => {
                    setMatchPattern(event.target.value);
                    setFormError(null);
                  }}
                  placeholder="aws|digitalocean|hetzner"
                  disabled={isSubmitting}
                />
              </div>

              <div className="space-y-1.5">
                <FieldLabel htmlFor="rule-target-account" required>
                  Target Account
                </FieldLabel>
                <AccountPathPicker
                  id="rule-target-account"
                  ariaLabel="Target Account"
                  accounts={accounts}
                  value={targetAccountId}
                  onValueChange={(nextId) => {
                    setTargetAccountId(nextId);
                    setFormError(null);
                  }}
                  placeholder="Select counterparty account..."
                  disabled={isSubmitting}
                />
              </div>

              <div className="space-y-1.5">
                <FieldLabel htmlFor="rule-tags">Auto-Tags</FieldLabel>
                <TagInput
                  id="rule-tags"
                  ariaLabel="Rule tags"
                  value={tagNames}
                  onChange={setTagNames}
                  suggestions={tags}
                  disabled={isSubmitting}
                />
              </div>

              <div className="space-y-1.5">
                <FieldLabel htmlFor="rule-active">Rule State</FieldLabel>
                <ToggleSwitch
                  id="rule-active"
                  label="Rule Active"
                  checked={isActive}
                  onChange={setIsActive}
                  onLabel="Active"
                  offLabel="Paused"
                  disabled={isSubmitting}
                />
              </div>

              <FieldError>{formError}</FieldError>
            </DialogBody>

            <DialogFooter>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => setModalOpen(false)}
                disabled={isSubmitting}
              >
                Cancel
              </Button>
              <Button type="submit" variant="primary" size="sm" loading={isSubmitting}>
                {editingRule ? "Save Rule" : "Create Rule"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={confirmDeleteRule !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            setConfirmDeleteRule(null);
          }
        }}
        title="Delete Automation Rule"
        description={
          confirmDeleteRule
            ? `Remove rule "${confirmDeleteRule.name}" (${confirmDeleteRule.matchPattern})? Previously tagged ledger entries are preserved.`
            : ""
        }
        confirmLabel="Confirm Delete"
        loading={pendingDeleteId !== null}
        onConfirm={() => {
          if (confirmDeleteRule) {
            deleteMutation.mutate(confirmDeleteRule.id);
          }
        }}
      />
    </div>
  );
}
