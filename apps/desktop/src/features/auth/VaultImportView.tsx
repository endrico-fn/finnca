import { ArrowLeft, FolderOpen } from "lucide-react";
import { type FormEvent, useState } from "react";
import { Button, DialogBody, DialogFooter, FieldError, FieldLabel, Input } from "@/components/ui";
import { commands } from "@/lib/bindings";
import { queryClient } from "@/lib/queryClient";
import { useSessionStore } from "@/stores/sessionStore";
import { useUiStore } from "@/stores/uiStore";
import { PasswordInput } from "./PasswordInput";
import { formatVaultModalError, safelyRefreshVaultRegistry } from "./vaultModalUtils";

function deriveVaultNameFromPath(filePath: string): string {
  const filename = filePath.split(/[/\\]/).pop() ?? "";
  return filename.replace(/\.finnca$/i, "").trim();
}

export interface VaultImportViewProps {
  onBack: () => void;
  onClose: () => void;
}

export function VaultImportView({ onBack, onClose }: VaultImportViewProps) {
  const vaults = useSessionStore((state) => state.vaults);
  const setUnlocked = useSessionStore((state) => state.setUnlocked);
  const canGoBack = vaults.length > 0;

  const [importPath, setImportPath] = useState("");
  const [importName, setImportName] = useState("");
  const [importPassword, setImportPassword] = useState("");
  const [importError, setImportError] = useState<string | null>(null);
  const [isImporting, setIsImporting] = useState(false);

  const handleBrowseFile = async () => {
    setImportError(null);
    try {
      const result = await commands.pickOpenFile({
        title: "Open Finnca Vault",
        defaultName: null,
        filters: [{ name: "Finnca Vault", extensions: ["finnca"] }],
      });
      if (result.status === "error") {
        setImportError(formatVaultModalError(result.error));
        return;
      }
      const selected = result.data;
      if (typeof selected === "string" && selected.length > 0) {
        setImportPath(selected);
        if (importName.trim().length === 0) {
          const suggested = deriveVaultNameFromPath(selected);
          if (suggested.length > 0) {
            setImportName(suggested);
          }
        }
      }
    } catch {
      setImportError("Native file dialog unavailable. Enter the .finnca file path manually.");
    }
  };

  const handleImportSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setImportError(null);

    const trimmedPath = importPath.trim();
    const trimmedName = importName.trim();
    if (trimmedPath.length === 0 || trimmedName.length === 0 || importPassword.length === 0) {
      setImportError("Vault file path, display name, and master password are all required.");
      return;
    }

    setIsImporting(true);
    try {
      const result = await commands.registerExistingVault(trimmedName, trimmedPath, importPassword);
      if (result.status === "error") {
        setImportError(formatVaultModalError(result.error));
        return;
      }

      const refreshed = await safelyRefreshVaultRegistry();
      setImportPassword("");
      queryClient.clear();
      useUiStore.getState().resetTransientUi();
      setUnlocked(result.data, refreshed ?? undefined);
      onClose();
    } catch (error) {
      setImportError(error instanceof Error ? error.message : "Failed to open existing vault.");
    } finally {
      setIsImporting(false);
    }
  };

  return (
    <form onSubmit={(event) => void handleImportSubmit(event)} noValidate>
      <DialogBody className="space-y-4">
        <div className="space-y-1.5">
          <FieldLabel htmlFor="import-vault-path" required>
            Vault File Path
          </FieldLabel>
          <div className="flex items-center gap-2">
            <Input
              id="import-vault-path"
              mono
              value={importPath}
              onChange={(event) => setImportPath(event.target.value)}
              placeholder="/path/to/ledger.finnca"
              containerClassName="flex-1"
              disabled={isImporting}
            />
            <Button
              type="button"
              variant="secondary"
              size="md"
              leftIcon={<FolderOpen className="h-3.5 w-3.5" />}
              onClick={() => void handleBrowseFile()}
              disabled={isImporting}
            >
              Browse...
            </Button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <FieldLabel htmlFor="import-vault-name" required>
              Display Name
            </FieldLabel>
            <Input
              id="import-vault-name"
              value={importName}
              onChange={(event) => setImportName(event.target.value)}
              placeholder="e.g. Studio Archive"
              disabled={isImporting}
            />
          </div>

          <div className="space-y-1.5">
            <FieldLabel htmlFor="import-vault-password" required>
              Master Password
            </FieldLabel>
            <PasswordInput
              id="import-vault-password"
              value={importPassword}
              onChange={(event) => setImportPassword(event.target.value)}
              placeholder="Enter vault passphrase"
              disabled={isImporting}
            />
          </div>
        </div>

        <FieldError>{importError}</FieldError>
      </DialogBody>

      <DialogFooter className={canGoBack ? "justify-between" : "justify-end"}>
        {canGoBack && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            leftIcon={<ArrowLeft className="h-3.5 w-3.5" />}
            onClick={() => {
              setImportPassword("");
              setImportError(null);
              onBack();
            }}
          >
            Back to Vault List
          </Button>
        )}
        <div className="flex items-center gap-2">
          <Button type="button" variant="secondary" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" size="sm" loading={isImporting}>
            Open &amp; Unlock Vault
          </Button>
        </div>
      </DialogFooter>
    </form>
  );
}
