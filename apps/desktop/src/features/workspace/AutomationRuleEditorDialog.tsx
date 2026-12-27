import { type FormEvent, useEffect, useMemo, useState } from "react";
import {
  AccountPathPicker,
  Badge,
  Button,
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
  TagInput,
  ToggleSwitch,
} from "@/components/ui";
import { TAGS_QUERY_KEY } from "@/features/ledger/queryKeys";
import type {
  AccountListItem_Serialize,
  AutomationRuleItem,
  RuleMatchField,
  TagItem,
} from "@/lib/bindings";
import { commands } from "@/lib/bindings";
import { cn } from "@/lib/cn";
import { formatFinncaError } from "@/lib/format";
import { queryClient } from "@/lib/queryClient";
import { useUiStore } from "@/stores/uiStore";
import { RULES_QUERY_KEY } from "./queryKeys";

const I32_MIN = -2_147_483_648;
const I32_MAX = 2_147_483_647;
const MAX_SAMPLE_TEXT_LENGTH = 256;

function findUnsupportedRustRegexFeature(pattern: string): string | null {
  let inCharClass = false;
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === "\\") {
      const next = pattern[i + 1];
      if (!inCharClass && next && next >= "1" && next <= "9") {
        return `Backreference \\${next} is not supported by Finnca's linear-time regex engine.`;
      }
      i += 1;
      continue;
    }
    if (ch === "[" && !inCharClass) {
      inCharClass = true;
      continue;
    }
    if (ch === "]" && inCharClass) {
      inCharClass = false;
      continue;
    }
    if (!inCharClass && ch === "(" && pattern[i + 1] === "?") {
      const rest = pattern.slice(i + 2);
      if (
        rest.startsWith("=") ||
        rest.startsWith("!") ||
        rest.startsWith("<=") ||
        rest.startsWith("<!")
      ) {
        return "Look-around assertions ((?=...), (?!...), (?<=...), (?<!...)) are not supported by Finnca's linear-time regex engine.";
      }
    }
  }
  return null;
}

function compileRulePreviewRegex(rawPattern: string): {
  valid: boolean;
  regex: RegExp | null;
  error: string | null;
} {
  const trimmed = rawPattern.trim();
  if (trimmed.length === 0) {
    return { valid: true, regex: null, error: null };
  }

  const unsupported = findUnsupportedRustRegexFeature(trimmed);
  if (unsupported) {
    return { valid: false, regex: null, error: unsupported };
  }

  // Handle leading Rust inline case-sensitivity flags (`(?i)` / `(?-i)`).
  let jsSource = trimmed;
  let flags = "i";
  if (jsSource.startsWith("(?i)")) {
    jsSource = jsSource.slice(4);
    flags = "i";
  } else if (jsSource.startsWith("(?-i)")) {
    jsSource = jsSource.slice(5);
    flags = "";
  }

  try {
    return { valid: true, regex: new RegExp(jsSource, flags), error: null };
  } catch (err) {
    return {
      valid: false,
      regex: null,
      error: err instanceof Error ? err.message : "Invalid regular expression.",
    };
  }
}

const MATCH_FIELD_OPTIONS: ReadonlyArray<{
  value: RuleMatchField;
  label: string;
  hint: string;
}> = [
  { value: "Payee", label: "Payee", hint: "Merchant / counterparty" },
  { value: "Description", label: "Description", hint: "Memo / narrative" },
  { value: "Any", label: "Any", hint: "Payee or description" },
];

export interface AutomationRuleEditorDialogProps {
  open: boolean;
  editingRule: AutomationRuleItem | null;
  accounts: readonly AccountListItem_Serialize[];
  tags: readonly TagItem[];
  onOpenChange: (open: boolean) => void;
}

export function AutomationRuleEditorDialog({
  open,
  editingRule,
  accounts,
  tags,
  onOpenChange,
}: AutomationRuleEditorDialogProps) {
  const pushToast = useUiStore((state) => state.pushToast);
  const [name, setName] = useState("");
  const [priorityText, setPriorityText] = useState("10");
  const [matchField, setMatchField] = useState<RuleMatchField>("Any");
  const [matchPattern, setMatchPattern] = useState("");
  const [targetAccountId, setTargetAccountId] = useState("");
  const [tagNames, setTagNames] = useState<string[]>([]);
  const [isActive, setIsActive] = useState(true);
  const [sampleText, setSampleText] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const regexStatus = useMemo(() => compileRulePreviewRegex(matchPattern), [matchPattern]);

  const sampleMatchResult = useMemo(() => {
    if (!regexStatus.valid || !regexStatus.regex || sampleText.trim().length === 0) {
      return null;
    }
    return regexStatus.regex.test(sampleText);
  }, [regexStatus, sampleText]);

  useEffect(() => {
    if (!open) {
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
    setSampleText("");
    setFormError(null);
  }, [open, editingRule]);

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
    if (!regexStatus.valid) {
      setFormError(regexStatus.error ?? "Match pattern is not a valid regular expression.");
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

      onOpenChange(false);
    } catch (error) {
      setFormError(error instanceof Error ? error.message : "Failed to save automation rule.");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="lg">
        <DialogHeader>
          <DialogTitle>{editingRule ? "Edit Automation Rule" : "New Automation Rule"}</DialogTitle>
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
                  invalid={Boolean(formError)}
                  aria-describedby={formError ? "rule-form-error" : undefined}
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
              <div className="flex items-center justify-between gap-2">
                <FieldLabel htmlFor="rule-pattern" required hint="Case-insensitive regex">
                  Match Pattern
                </FieldLabel>
                {!regexStatus.valid && (
                  <Badge tone="negative" size="xs" mono>
                    Invalid Regex
                  </Badge>
                )}
              </div>
              <Input
                id="rule-pattern"
                mono
                value={matchPattern}
                onChange={(event) => {
                  setMatchPattern(event.target.value);
                  setFormError(null);
                }}
                placeholder="aws|digitalocean|hetzner"
                invalid={!regexStatus.valid}
                aria-describedby={!regexStatus.valid ? "rule-pattern-syntax-error" : undefined}
                disabled={isSubmitting}
              />
              {!regexStatus.valid && (
                <FieldError id="rule-pattern-syntax-error">{regexStatus.error}</FieldError>
              )}
              <div className="flex items-center gap-2 pt-0.5">
                <Input
                  id="rule-pattern-test"
                  inputSize="sm"
                  maxLength={MAX_SAMPLE_TEXT_LENGTH}
                  value={sampleText}
                  onChange={(event) => setSampleText(event.target.value)}
                  placeholder="Dry-run test: type a sample payee or description..."
                  aria-label="Dry-run sample text"
                  containerClassName="flex-1"
                  disabled={isSubmitting}
                />
                {sampleMatchResult !== null && (
                  <Badge
                    tone={sampleMatchResult ? "positive" : "neutral"}
                    size="xs"
                    mono
                    data-testid="rule-pattern-test-result"
                  >
                    {sampleMatchResult ? "Match" : "No match"}
                  </Badge>
                )}
              </div>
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

            <FieldError id="rule-form-error">{formError}</FieldError>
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
            <Button type="submit" variant="primary" size="sm" loading={isSubmitting}>
              {editingRule ? "Save Rule" : "Create Rule"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
