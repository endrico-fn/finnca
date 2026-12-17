import {
  AlertTriangle,
  ArrowLeft,
  ArrowRightLeft,
  Database,
  FolderOpen,
  Plus,
  Trash2,
} from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import {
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
} from "@/components/ui";
import { commands, type VaultSummary_Serialize } from "@/lib/bindings";
import { cn } from "@/lib/cn";
import { formatFinncaError } from "@/lib/format";
import { queryClient } from "@/lib/queryClient";
import { useSessionStore } from "@/stores/sessionStore";
import { useUiStore } from "@/stores/uiStore";
import { PasswordInput } from "./PasswordInput";

export type VaultManagerView = "list" | "import";

export interface VaultManagerModalProps {
  initialView?: VaultManagerView;
  onCloseReset?: () => void;
}

function formatVaultDate(isoTimestamp: string | null): string {
  if (!isoTimestamp) {
    return "Never opened";
  }
  const parsed = new Date(isoTimestamp);
  if (Number.isNaN(parsed.getTime())) {
    return isoTimestamp;
  }
  return parsed.toISOString().slice(0, 16).replace("T", " ");
}

function deriveVaultNameFromPath(filePath: string): string {
  const filename = filePath.split(/[/\\]/).pop() ?? "";
  return filename.replace(/\.finnca$/i, "").trim();
}

function formatErrorForModal(error: Parameters<typeof formatFinncaError>[0]): string {
  if (error.code === "InvalidPassphrase") {
    return "Invalid master passphrase. Please check your entry and try again.";
  }
  return formatFinncaError(error);
}

/**
 * Multi-vault registry manager modal supporting switching active vaults,
 * opening portable `.finnca` files, initiating new vault creation, and
 * permanently deleting vaults with password + exact name confirmation.
 */
export function VaultManagerModal({ initialView = "list", onCloseReset }: VaultManagerModalProps) {
  const open = useUiStore((state) => state.vaultManagerOpen);
  const setVaultManagerOpen = useUiStore((state) => state.setVaultManagerOpen);
  const pushToast = useUiStore((state) => state.pushToast);

  const status = useSessionStore((state) => state.status);
  const vaults = useSessionStore((state) => state.vaults);
  const activeVaultId = useSessionStore((state) => state.activeVaultId);
  const setVaults = useSessionStore((state) => state.setVaults);
  const setBootState = useSessionStore((state) => state.setBootState);
  const setUnlocked = useSessionStore((state) => state.setUnlocked);

  const [view, setView] = useState<VaultManagerView>(initialView);
  const [listError, setListError] = useState<string | null>(null);
  const [switchingId, setSwitchingId] = useState<string | null>(null);

  const [deletingVaultId, setDeletingVaultId] = useState<string | null>(null);
  const [deletePassword, setDeletePassword] = useState("");
  const [deleteConfirmName, setDeleteConfirmName] = useState("");
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  const [importPath, setImportPath] = useState("");
  const [importName, setImportName] = useState("");
  const [importPassword, setImportPassword] = useState("");
  const [importError, setImportError] = useState<string | null>(null);
  const [isImporting, setIsImporting] = useState(false);

  useEffect(() => {
    if (!open) {
      setDeletingVaultId(null);
      setDeletePassword("");
      setDeleteConfirmName("");
      setDeleteError(null);
      setImportPath("");
      setImportName("");
      setImportPassword("");
      setImportError(null);
      setListError(null);
      return;
    }

    setView(initialView);
    let active = true;
    const refreshRegistry = async () => {
      try {
        const res = await commands.listVaults();
        if (active && res?.status === "ok") {
          setVaults(res.data);
        }
      } catch {
        // Keep store snapshot when running outside a Tauri host.
      }
    };
    void refreshRegistry();
    return () => {
      active = false;
    };
  }, [initialView, open, setVaults]);

  const handleOpenChange = (nextOpen: boolean) => {
    setVaultManagerOpen(nextOpen);
    if (!nextOpen) {
      onCloseReset?.();
    }
  };

  const safelyRefreshVaults = async (): Promise<VaultSummary_Serialize[] | null> => {
    try {
      const res = await commands.listVaults();
      if (res?.status === "ok") {
        return res.data;
      }
    } catch {
      // Ignore secondary refresh error outside Tauri host.
    }
    return null;
  };

  const handleSwitchVault = async (vault: VaultSummary_Serialize) => {
    setListError(null);
    setSwitchingId(vault.id);
    try {
      const result = await commands.switchVault(vault.id);
      if (result.status === "error") {
        setListError(formatErrorForModal(result.error));
        return;
      }

      const wasUnlocked = status === "unlocked";
      const refreshed = await safelyRefreshVaults();
      const nextVaults =
        refreshed ??
        vaults.map((item) => ({
          ...item,
          isActive: item.id === vault.id,
        }));

      queryClient.clear();
      useUiStore.getState().resetTransientUi();
      setBootState(nextVaults, {
        activeVaultId: vault.id,
        status: "locked",
        lockReason: wasUnlocked ? "Switched" : null,
      });
      handleOpenChange(false);
    } catch (error) {
      setListError(error instanceof Error ? error.message : "Failed to switch active vault.");
    } finally {
      setSwitchingId(null);
    }
  };

  const handleCreateNewVault = async () => {
    handleOpenChange(false);
    if (status === "unlocked") {
      queryClient.clear();
      useUiStore.getState().resetTransientUi();
      try {
        await commands.lockVault();
      } catch {
        // Fail closed locally even if IPC lock fails.
      }
      useSessionStore.getState().clearSensitiveState("Manual");
    }
    setBootState(useSessionStore.getState().vaults, { status: "register" });
  };

  const startDeleteVault = (vault: VaultSummary_Serialize) => {
    setDeletingVaultId(vault.id);
    setDeletePassword("");
    setDeleteConfirmName("");
    setDeleteError(null);
  };

  const cancelDeleteVault = () => {
    setDeletingVaultId(null);
    setDeletePassword("");
    setDeleteConfirmName("");
    setDeleteError(null);
  };

  const handleConfirmDelete = async (vault: VaultSummary_Serialize) => {
    if (deletePassword.length === 0 || deleteConfirmName !== vault.name) {
      return;
    }

    setDeleteError(null);
    setIsDeleting(true);
    try {
      const result = await commands.deleteVault(vault.id, deletePassword, deleteConfirmName);
      if (result.status === "error") {
        setDeleteError(formatErrorForModal(result.error));
        return;
      }

      const refreshed = await safelyRefreshVaults();
      const remainingVaults = refreshed ?? vaults.filter((item) => item.id !== vault.id);

      if (remainingVaults.length === 0) {
        queryClient.clear();
        useUiStore.getState().resetTransientUi();
        setBootState([], { status: "register" });
        handleOpenChange(false);
        pushToast({
          tone: "neutral",
          title: "Vault permanently deleted",
          description: `"${vault.name}" was removed from disk and the local registry.`,
        });
        return;
      }

      if (vault.id === activeVaultId) {
        queryClient.clear();
        useUiStore.getState().resetTransientUi();
        setBootState(remainingVaults, {
          status: "locked",
          lockReason: "Deleted",
        });
        handleOpenChange(false);
      } else {
        setVaults(remainingVaults);
        cancelDeleteVault();
      }

      pushToast({
        tone: "neutral",
        title: "Vault permanently deleted",
        description: `"${vault.name}" was removed from disk and the local registry.`,
      });
    } catch (error) {
      setDeleteError(error instanceof Error ? error.message : "Failed to delete vault.");
    } finally {
      setIsDeleting(false);
    }
  };

  const handleBrowseFile = async () => {
    setImportError(null);
    try {
      const result = await commands.pickOpenFile({
        title: "Open Finnca Vault",
        defaultName: null,
        filters: [{ name: "Finnca Vault", extensions: ["finnca"] }],
      });
      if (result.status === "error") {
        setImportError(formatErrorForModal(result.error));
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
        setImportError(formatErrorForModal(result.error));
        return;
      }

      const refreshed = await safelyRefreshVaults();
      setImportPassword("");
      queryClient.clear();
      useUiStore.getState().resetTransientUi();
      setUnlocked(result.data, refreshed ?? undefined);
      handleOpenChange(false);
    } catch (error) {
      setImportError(error instanceof Error ? error.message : "Failed to open existing vault.");
    } finally {
      setIsImporting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent size="lg">
        <DialogHeader>
          <DialogTitle>
            {view === "import" ? "Open Existing .finnca Vault" : "Vault Manager"}
          </DialogTitle>
          <DialogDescription>
            {view === "import"
              ? "Register and unlock a portable encrypted .finnca vault file from disk."
              : "Switch active vaults, open portable .finnca files, or permanently delete encrypted vaults."}
          </DialogDescription>
        </DialogHeader>

        {view === "import" ? (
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

            <DialogFooter className="justify-between">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                leftIcon={<ArrowLeft className="h-3.5 w-3.5" />}
                onClick={() => {
                  setImportPassword("");
                  setImportError(null);
                  setView("list");
                }}
              >
                Back to Vault List
              </Button>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => handleOpenChange(false)}
                >
                  Cancel
                </Button>
                <Button type="submit" variant="primary" size="sm" loading={isImporting}>
                  Open &amp; Unlock Vault
                </Button>
              </div>
            </DialogFooter>
          </form>
        ) : (
          <>
            <DialogBody className="space-y-3">
              {listError && (
                <div
                  role="alert"
                  className="rounded-xs border border-negative-border bg-negative-subtle px-3 py-2 text-xs text-negative"
                >
                  {listError}
                </div>
              )}

              {vaults.length === 0 ? (
                <div className="rounded-xs border border-hairline bg-canvas px-4 py-8 text-center">
                  <Database
                    aria-hidden="true"
                    className="mx-auto mb-2 h-5 w-5 text-ink-muted"
                    strokeWidth={1.5}
                  />
                  <p className="text-xs font-medium text-ink">No vaults registered</p>
                  <p className="mt-1 text-[11px] text-ink-muted">
                    Create a new encrypted vault or open an existing `.finnca` file.
                  </p>
                </div>
              ) : (
                <div className="max-h-80 space-y-2 overflow-y-auto pr-0.5">
                  {vaults.map((vault) => {
                    const isActive = vault.id === activeVaultId;
                    const isDeletingThis = deletingVaultId === vault.id;
                    const canDelete =
                      deletePassword.length > 0 && deleteConfirmName === vault.name && !isDeleting;

                    return (
                      <div
                        key={vault.id}
                        className={cn(
                          "rounded-xs border bg-canvas p-3 transition-colors",
                          isActive ? "border-accent-border" : "border-hairline-strong",
                        )}
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="truncate text-[13px] font-medium text-ink">
                                {vault.name}
                              </span>
                              {isActive && (
                                <Badge tone="accent" size="xs">
                                  Active
                                </Badge>
                              )}
                              {!vault.fileExists && (
                                <Badge tone="negative" size="xs">
                                  Missing
                                </Badge>
                              )}
                            </div>
                            <p
                              title={vault.filePath}
                              className="mt-1 truncate font-mono text-[11px] text-ink-muted"
                            >
                              {vault.filePath}
                            </p>
                            <p className="mt-1 font-mono text-[10px] text-ink-subtle tabular-nums">
                              Last opened: {formatVaultDate(vault.lastOpenedAt)}
                            </p>
                          </div>

                          <div className="flex shrink-0 items-center gap-1.5">
                            {!isActive && (
                              <Button
                                type="button"
                                variant="secondary"
                                size="xs"
                                aria-label={`Switch to ${vault.name}`}
                                loading={switchingId === vault.id}
                                leftIcon={<ArrowRightLeft className="h-3 w-3" />}
                                onClick={() => void handleSwitchVault(vault)}
                              >
                                Switch
                              </Button>
                            )}
                            <Button
                              type="button"
                              variant="danger"
                              size="xs"
                              aria-label={`Delete ${vault.name}`}
                              leftIcon={<Trash2 className="h-3 w-3" />}
                              onClick={() =>
                                isDeletingThis ? cancelDeleteVault() : startDeleteVault(vault)
                              }
                            >
                              Delete
                            </Button>
                          </div>
                        </div>

                        {isDeletingThis && (
                          <div className="mt-3 space-y-3 border-t border-hairline pt-3">
                            <div className="flex items-start gap-2 rounded-xs border border-negative-border bg-negative-subtle px-2.5 py-2 text-[11px] text-negative">
                              <AlertTriangle
                                aria-hidden="true"
                                className="mt-0.5 h-3.5 w-3.5 shrink-0"
                              />
                              <span>
                                Permanent deletion removes the encrypted `.finnca` file from disk.
                                Enter the master password and type{" "}
                                <strong className="font-mono text-ink">{vault.name}</strong> exactly
                                to confirm.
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
                                  value={deletePassword}
                                  onChange={(event) => setDeletePassword(event.target.value)}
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
                                  onChange={(event) => setDeleteConfirmName(event.target.value)}
                                  placeholder={`Type "${vault.name}"`}
                                  disabled={isDeleting}
                                />
                              </div>
                            </div>

                            <FieldError>{deleteError}</FieldError>

                            <div className="flex items-center justify-end gap-2">
                              <Button
                                type="button"
                                variant="ghost"
                                size="xs"
                                onClick={cancelDeleteVault}
                                disabled={isDeleting}
                              >
                                Cancel
                              </Button>
                              <Button
                                type="button"
                                variant="danger"
                                size="xs"
                                disabled={!canDelete}
                                loading={isDeleting}
                                onClick={() => void handleConfirmDelete(vault)}
                              >
                                Delete Permanently
                              </Button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </DialogBody>

            <DialogFooter className="justify-between">
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  leftIcon={<FolderOpen className="h-3.5 w-3.5" />}
                  onClick={() => setView("import")}
                >
                  Open Existing .finnca
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  leftIcon={<Plus className="h-3.5 w-3.5" />}
                  onClick={() => void handleCreateNewVault()}
                >
                  Create New Vault
                </Button>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => handleOpenChange(false)}
              >
                Close
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
