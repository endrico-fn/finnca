import { AlertTriangle } from "lucide-react";
import { Button, FieldError, FieldLabel, Input } from "@/components/ui";
import type { VaultSummary_Serialize } from "@/lib/bindings";
import { PasswordInput } from "./PasswordInput";

export interface VaultDeleteFormProps {
  vault: VaultSummary_Serialize;
  deletePassword: string;
  deleteConfirmName: string;
  deleteError: string | null;
  isDeleting: boolean;
  onPasswordChange: (value: string) => void;
  onConfirmNameChange: (value: string) => void;
  onCancel: () => void;
  onConfirm: () => void;
}

export function VaultDeleteForm({
  vault,
  deletePassword,
  deleteConfirmName,
  deleteError,
  isDeleting,
  onPasswordChange,
  onConfirmNameChange,
  onCancel,
  onConfirm,
}: VaultDeleteFormProps) {
  const canDelete = deletePassword.length > 0 && deleteConfirmName === vault.name && !isDeleting;

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (canDelete) {
          onConfirm();
        }
      }}
      noValidate
      className="mt-3 space-y-3 border-t border-hairline pt-3"
    >
      <div className="flex items-start gap-2 rounded-xs border border-negative-border bg-negative-subtle px-2.5 py-2 text-label text-negative">
        <AlertTriangle aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        <span>
          Permanent deletion removes the encrypted `.finnca` file from disk. Enter the master
          password and type <strong className="font-mono text-ink">{vault.name}</strong> exactly to
          confirm.
        </span>
      </div>

      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        <div className="space-y-1">
          <FieldLabel htmlFor="delete-vault-password" required>
            Master Password
          </FieldLabel>
          <PasswordInput
            id="delete-vault-password"
            inputSize="sm"
            autoComplete="current-password"
            value={deletePassword}
            onChange={(event) => onPasswordChange(event.target.value)}
            placeholder="Enter vault passphrase"
            disabled={isDeleting}
          />
        </div>

        <div className="space-y-1">
          <FieldLabel htmlFor="delete-vault-confirm-name" required>
            Confirm Vault Name
          </FieldLabel>
          <Input
            id="delete-vault-confirm-name"
            inputSize="sm"
            value={deleteConfirmName}
            onChange={(event) => onConfirmNameChange(event.target.value)}
            placeholder={`Type "${vault.name}"`}
            invalid={Boolean(deleteError)}
            aria-describedby={deleteError ? "delete-vault-error" : undefined}
            disabled={isDeleting}
          />
        </div>
      </div>

      <FieldError id="delete-vault-error">{deleteError}</FieldError>

      <div className="flex items-center justify-end gap-2">
        <Button type="button" variant="ghost" size="xs" onClick={onCancel} disabled={isDeleting}>
          Cancel
        </Button>
        <Button type="submit" variant="danger" size="xs" disabled={!canDelete} loading={isDeleting}>
          Delete Permanently
        </Button>
      </div>
    </form>
  );
}
