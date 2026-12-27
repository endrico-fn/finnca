import { useMutation, useQuery } from "@tanstack/react-query";
import { Edit3, Plus, Sparkles, Trash2 } from "lucide-react";
import { useState } from "react";
import {
  AccountPathDisplay,
  AlertBanner,
  Badge,
  Button,
  ConfirmDialog,
  LoadingState,
  Panel,
  PanelBody,
  PanelHeader,
  Status,
} from "@/components/ui";
import { useVaultAccounts, useVaultTags } from "@/hooks/useVaultQueries";
import { expectOk } from "@/lib/api";
import { type AutomationRuleItem, commands } from "@/lib/bindings";
import { cn } from "@/lib/cn";
import { queryClient } from "@/lib/queryClient";
import { useSessionStore } from "@/stores/sessionStore";
import { useUiStore } from "@/stores/uiStore";
import { AutomationRuleEditorDialog } from "./AutomationRuleEditorDialog";
import { RULES_QUERY_KEY, rulesListQueryKey } from "./queryKeys";

export function AutomationRulesPanel() {
  const session = useSessionStore((state) => state.session);
  const pushToast = useUiStore((state) => state.pushToast);
  const vaultId = session?.vaultId;

  const [modalOpen, setModalOpen] = useState(false);
  const [editingRule, setEditingRule] = useState<AutomationRuleItem | null>(null);
  const [confirmDeleteRule, setConfirmDeleteRule] = useState<AutomationRuleItem | null>(null);
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);

  const rulesQuery = useQuery({
    queryKey: rulesListQueryKey(vaultId),
    enabled: Boolean(session),
    queryFn: async () => expectOk(await commands.listRules()),
  });

  const accountsQuery = useVaultAccounts();
  const tagsQuery = useVaultTags();

  const deleteMutation = useMutation({
    mutationFn: async (ruleId: string) => {
      expectOk(await commands.deleteRule(ruleId));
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
            <AlertBanner
              tone="negative"
              onRetry={() => void rulesQuery.refetch()}
              className="px-3 py-2"
            >
              {rulesQuery.error instanceof Error
                ? rulesQuery.error.message
                : "Failed to load automation rules."}
            </AlertBanner>
          ) : rulesQuery.isLoading ? (
            <LoadingState label="Loading automation rules..." />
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

      <AutomationRuleEditorDialog
        open={modalOpen}
        editingRule={editingRule}
        accounts={accounts}
        tags={tags}
        onOpenChange={(nextOpen) => {
          setModalOpen(nextOpen);
          if (!nextOpen) {
            setEditingRule(null);
          }
        }}
      />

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
