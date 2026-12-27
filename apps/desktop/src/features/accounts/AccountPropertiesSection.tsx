import { Archive, ArchiveRestore, Lock, Save, Trash2 } from "lucide-react";
import {
  Badge,
  Button,
  Combobox,
  ConfirmDialog,
  FieldError,
  FieldLabel,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui";
import type { AccountListItem, CashFlowActivity } from "@/lib/bindings";
import { CASH_FLOW_ACTIVITIES, formatCashEquivalentChoice } from "./accountMeta";
import { useAccountPropertiesForm } from "./useAccountPropertiesForm";

export interface AccountPropertiesSectionProps {
  account: AccountListItem;
  baseCurrency?: string;
  onCloseDrawer: () => void;
  onDeleted?: () => void;
}

export function AccountPropertiesSection({
  account,
  baseCurrency = "",
  onCloseDrawer,
  onDeleted,
}: AccountPropertiesSectionProps) {
  const form = useAccountPropertiesForm({
    account,
    baseCurrency,
    onCloseDrawer,
    onDeleted,
  });
  const {
    editPath,
    editDescription,
    editPlaceholder,
    editCurrency,
    editCashFlowActivity,
    editCashEquivalent,
    cascadeArchiveChildren,
    editError,
    setEditError,
    isSaving,
    isArchiving,
    confirmDeleteOpen,
    isDeleting,
    canEditCurrency,
    canTogglePlaceholder,
    currencyOptions,
    typeMeta,
    isDirty,
    canDeleteAccount,
    deleteDisabledReason,
  } = form;

  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-mono text-caption font-medium uppercase tracking-wider text-ink-muted">
          Account Properties
        </h3>
        {account.isSystem && (
          <Badge tone="warning" size="xs">
            <Lock aria-hidden="true" className="h-2.5 w-2.5" />
            <span>System Locked</span>
          </Badge>
        )}
      </div>

      {account.isSystem && (
        <p className="rounded-xs border border-hairline bg-canvas px-2.5 py-2 text-label text-ink-muted">
          System-managed FX clearing accounts cannot be renamed or archived.
        </p>
      )}

      <form onSubmit={(event) => void form.handleSave(event)} className="space-y-3" noValidate>
        <div className="space-y-1.5">
          <FieldLabel
            htmlFor="inspector-account-path"
            required
            hint={`Root: ${typeMeta.rootPrefix}`}
          >
            Account Path
          </FieldLabel>
          <Input
            id="inspector-account-path"
            mono
            inputSize="sm"
            value={editPath}
            onChange={(event) => form.handlePathChange(event.target.value)}
            invalid={Boolean(editError)}
            aria-describedby={editError ? "account-edit-error" : undefined}
            disabled={account.isSystem || isSaving}
          />
          {account.childCount > 0 && editPath.trim() !== account.path && (
            <p className="text-label text-accent">
              Renaming cascades to {account.childCount} descendant subaccount(s) and matching
              budgets.
            </p>
          )}
        </div>

        {!account.isSystem && (
          <label className="flex min-h-6 cursor-pointer items-start gap-2.5 rounded-xs border border-hairline bg-canvas px-2.5 py-2 text-xs">
            <input
              type="checkbox"
              checked={editPlaceholder}
              disabled={!canTogglePlaceholder || isSaving}
              onChange={(event) => form.handlePlaceholderChange(event.target.checked)}
              className="mt-0.5 h-4 w-4 accent-accent"
            />
            <span className="min-w-0 flex-1">
              <span className="block font-medium text-ink">Group / Placeholder account</span>
              <span className="block text-label text-ink-muted">
                {canTogglePlaceholder
                  ? "Aggregates child subaccount balances without accepting direct postings."
                  : "Locked because direct postings already exist on this account."}
              </span>
            </span>
          </label>
        )}

        <div className="space-y-1.5">
          <FieldLabel
            htmlFor="inspector-account-currency"
            hint={canEditCurrency ? "Editable while unused" : "Locked after postings"}
          >
            Currency
          </FieldLabel>
          {canEditCurrency ? (
            <Combobox
              id="inspector-account-currency"
              ariaLabel="Edit account currency"
              options={currencyOptions}
              value={editCurrency}
              onValueChange={form.handleCurrencyChange}
              placeholder="Select currency..."
              searchPlaceholder="Search currency code or name..."
              disabled={isSaving}
            />
          ) : (
            <div className="flex items-center justify-between rounded-xs border border-hairline bg-canvas px-2.5 py-1.5 text-xs text-ink-muted">
              <span className="font-mono text-ink-secondary">
                {account.currencyCode ?? (account.isPlaceholder ? "GROUP" : "MULTI")}
              </span>
              <span className="inline-flex items-center gap-1 text-label">
                <Lock aria-hidden="true" className="h-3 w-3" />
                <span>
                  {account.isSystem ? "System fixed" : `${account.postingCount} posting(s)`}
                </span>
              </span>
            </div>
          )}
        </div>

        <div className="space-y-1.5">
          <FieldLabel htmlFor="inspector-account-description">Description</FieldLabel>
          <Input
            id="inspector-account-description"
            inputSize="sm"
            value={editDescription}
            onChange={(event) => form.handleDescriptionChange(event.target.value)}
            placeholder="Optional notes"
            disabled={account.isSystem || isSaving}
          />
        </div>

        <div className="space-y-3 rounded-xs border border-hairline bg-canvas/60 px-2.5 py-2.5">
          <span className="block font-mono text-caption font-medium uppercase tracking-wider text-ink-muted">
            Classification
          </span>
          <div className="space-y-1.5">
            <FieldLabel htmlFor="inspector-cash-flow-activity" hint="Cash flow statement bucket">
              Cash Flow Activity
            </FieldLabel>
            <Select
              value={editCashFlowActivity}
              onValueChange={(value) =>
                form.handleCashFlowActivityChange(value as CashFlowActivity)
              }
              disabled={account.isSystem || isSaving}
            >
              <SelectTrigger id="inspector-cash-flow-activity" aria-label="Cash flow activity">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {CASH_FLOW_ACTIVITIES.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    <span>{item.label}</span>
                    <span className="ml-2 text-label text-ink-muted">· {item.hint}</span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {account.accountType === "Asset" && (
            <div className="space-y-1.5">
              <FieldLabel htmlFor="inspector-cash-equivalent" hint="Liquidity and runway">
                Cash Equivalent
              </FieldLabel>
              <Select
                value={formatCashEquivalentChoice(editCashEquivalent)}
                onValueChange={(value) => form.handleCashEquivalentChange(value === "cash")}
                disabled={account.isSystem || isSaving}
              >
                <SelectTrigger id="inspector-cash-equivalent" aria-label="Cash equivalent">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={formatCashEquivalentChoice(true)}>Cash equivalent</SelectItem>
                  <SelectItem value={formatCashEquivalentChoice(false)}>Non-cash asset</SelectItem>
                </SelectContent>
              </Select>
            </div>
          )}
        </div>

        {account.childCount > 0 && !account.isSystem && (
          <label className="flex min-h-6 cursor-pointer items-center gap-2 text-label text-ink-secondary">
            <input
              type="checkbox"
              checked={cascadeArchiveChildren}
              disabled={isArchiving || isSaving}
              onChange={(event) => form.setCascadeArchiveChildren(event.target.checked)}
              className="h-4 w-4 accent-accent"
            />
            <span>
              Also {account.isArchived ? "restore" : "archive"} {account.childCount} descendant
              subaccount(s)
            </span>
          </label>
        )}

        <FieldError id="account-edit-error">{editError}</FieldError>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              type="button"
              variant={account.isArchived ? "secondary" : "danger"}
              size="xs"
              leftIcon={
                account.isArchived ? (
                  <ArchiveRestore aria-hidden="true" className="h-3.5 w-3.5" />
                ) : (
                  <Archive aria-hidden="true" className="h-3.5 w-3.5" />
                )
              }
              disabled={account.isSystem || isSaving || isArchiving || isDeleting}
              loading={isArchiving}
              onClick={() => void form.handleToggleArchive()}
            >
              {account.isArchived ? "Restore Account" : "Archive Account"}
            </Button>

            {canDeleteAccount ? (
              <Button
                type="button"
                variant="danger"
                size="xs"
                leftIcon={<Trash2 aria-hidden="true" className="h-3.5 w-3.5" />}
                disabled={isSaving || isArchiving || isDeleting}
                onClick={() => {
                  setEditError(null);
                  form.setConfirmDeleteOpen((prev) => !prev);
                }}
              >
                Delete Account
              </Button>
            ) : (
              <Tooltip>
                <TooltipTrigger asChild>
                  <span className="inline-flex">
                    <Button
                      type="button"
                      variant="danger"
                      size="xs"
                      leftIcon={<Trash2 aria-hidden="true" className="h-3.5 w-3.5" />}
                      disabled
                    >
                      Delete Account
                    </Button>
                  </span>
                </TooltipTrigger>
                <TooltipContent>{deleteDisabledReason}</TooltipContent>
              </Tooltip>
            )}
          </div>

          <Button
            type="submit"
            variant="primary"
            size="xs"
            leftIcon={<Save aria-hidden="true" className="h-3.5 w-3.5" />}
            disabled={account.isSystem || !isDirty || isSaving || isArchiving || isDeleting}
            loading={isSaving}
          >
            Save Changes
          </Button>
        </div>
      </form>

      <ConfirmDialog
        open={confirmDeleteOpen && canDeleteAccount}
        onOpenChange={form.setConfirmDeleteOpen}
        title="Delete Account"
        description="Permanently delete this unused account? This action cannot be undone."
        loading={isDeleting}
        onConfirm={() => void form.handleConfirmDelete()}
      />
    </section>
  );
}
