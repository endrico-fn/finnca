import { ArrowRightLeft, Database, FolderOpen, Pencil, Plus, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import {
  AlertBanner,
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
  Input,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui";
import { commands, type VaultSummary_Serialize } from "@/lib/bindings";
import { cn } from "@/lib/cn";
import { queryClient } from "@/lib/queryClient";
import { useSessionStore } from "@/stores/sessionStore";
import { useUiStore } from "@/stores/uiStore";
import { VaultDeleteForm } from "./VaultDeleteForm";
import { VaultImportView } from "./VaultImportView";
import { formatVaultModalError, safelyRefreshVaultRegistry } from "./vaultModalUtils";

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
  return `${parsed.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

export function VaultManagerModal({ initialView, onCloseReset }: VaultManagerModalProps) {
  const open = useUiStore((state) => state.vaultManagerOpen);
  const storeModalView = useUiStore((state) => state.vaultManagerView);
  const setVaultManagerOpen = useUiStore((state) => state.setVaultManagerOpen);
  const pushToast = useUiStore((state) => state.pushToast);

  const status = useSessionStore((state) => state.status);
  const vaults = useSessionStore((state) => state.vaults);
  const activeVaultId = useSessionStore((state) => state.activeVaultId);
  const setVaults = useSessionStore((state) => state.setVaults);
  const renameVaultInState = useSessionStore((state) => state.renameVaultInState);
  const setBootState = useSessionStore((state) => state.setBootState);

  const resolvedInitialView = initialView ?? storeModalView;
  const [view, setView] = useState<VaultManagerView>(resolvedInitialView);
  const [isImportBusy, setIsImportBusy] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [switchingId, setSwitchingId] = useState<string | null>(null);

  const [renamingVaultId, setRenamingVaultId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [renameError, setRenameError] = useState<string | null>(null);
  const [isRenaming, setIsRenaming] = useState(false);

  const [deletingVaultId, setDeletingVaultId] = useState<string | null>(null);
  const [deletePassword, setDeletePassword] = useState("");
  const [deleteConfirmName, setDeleteConfirmName] = useState("");
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  useEffect(() => {
    if (!open) {
      setIsImportBusy(false);
      setRenamingVaultId(null);
      setRenameDraft("");
      setRenameError(null);
      setDeletingVaultId(null);
      setDeletePassword("");
      setDeleteConfirmName("");
      setDeleteError(null);
      setListError(null);
      return;
    }

    setView(resolvedInitialView);
    let active = true;
    const refreshRegistry = async () => {
      try {
        const res = await commands.listVaults();
        if (active && res?.status === "ok") {
          setVaults(res.data);
        }
      } catch {
        return;
      }
    };
    void refreshRegistry();
    return () => {
      active = false;
    };
  }, [resolvedInitialView, open, setVaults]);

  const isBusy = switchingId !== null || isRenaming || isDeleting || isImportBusy;

  const forceCloseModal = () => {
    setVaultManagerOpen(false);
    onCloseReset?.();
  };

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && isBusy) {
      return;
    }
    setVaultManagerOpen(nextOpen);
    if (!nextOpen) {
      onCloseReset?.();
    }
  };

  const handleSwitchVault = async (vault: VaultSummary_Serialize) => {
    setListError(null);
    setSwitchingId(vault.id);
    try {
      const result = await commands.switchVault(vault.id);
      if (result.status === "error") {
        setListError(formatVaultModalError(result.error));
        return;
      }

      const wasUnlocked = status === "unlocked";
      const refreshed = await safelyRefreshVaultRegistry();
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
      forceCloseModal();
    } catch (error) {
      setListError(error instanceof Error ? error.message : "Failed to switch active vault.");
    } finally {
      setSwitchingId(null);
    }
  };

  const handleCreateNewVault = () => {
    const wasUnlocked = status === "unlocked";
    const currentVaults = useSessionStore.getState().vaults;
    queryClient.clear();
    useUiStore.getState().resetTransientUi();
    onCloseReset?.();
    setBootState(currentVaults, { status: "register" });
    if (wasUnlocked) {
      void commands.lockVault().catch(() => {});
    }
  };

  const startRenameVault = (vault: VaultSummary_Serialize) => {
    setDeletingVaultId(null);
    setRenamingVaultId(vault.id);
    setRenameDraft(vault.name);
    setRenameError(null);
  };

  const cancelRenameVault = () => {
    setRenamingVaultId(null);
    setRenameDraft("");
    setRenameError(null);
  };

  const handleConfirmRename = async (vault: VaultSummary_Serialize) => {
    const trimmed = renameDraft.trim();
    if (trimmed.length === 0) {
      setRenameError("Vault name cannot be empty.");
      return;
    }
    setRenameError(null);
    setIsRenaming(true);
    try {
      const result = await commands.renameVault(vault.id, trimmed);
      if (result.status === "error") {
        setRenameError(formatVaultModalError(result.error));
        return;
      }
      renameVaultInState(vault.id, result.data.name);
      cancelRenameVault();
      pushToast({
        tone: "positive",
        title: "Vault renamed",
        description: `Renamed "${vault.name}" to "${result.data.name}".`,
      });
    } catch (error) {
      setRenameError(error instanceof Error ? error.message : "Failed to rename vault.");
    } finally {
      setIsRenaming(false);
    }
  };

  const startDeleteVault = (vault: VaultSummary_Serialize) => {
    setRenamingVaultId(null);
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
        setDeleteError(formatVaultModalError(result.error));
        return;
      }

      const refreshed = await safelyRefreshVaultRegistry();
      const remainingVaults = refreshed ?? vaults.filter((item) => item.id !== vault.id);

      if (remainingVaults.length === 0) {
        queryClient.clear();
        useUiStore.getState().resetTransientUi();
        setBootState([], { status: "register" });
        forceCloseModal();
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
        forceCloseModal();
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
          <VaultImportView
            onBack={() => {
              setIsImportBusy(false);
              setView("list");
            }}
            onClose={() => handleOpenChange(false)}
            onBusyChange={setIsImportBusy}
          />
        ) : (
          <>
            <DialogBody className="space-y-3">
              {listError && (
                <AlertBanner tone="negative" className="px-3 py-2">
                  {listError}
                </AlertBanner>
              )}

              {vaults.length === 0 ? (
                <div className="rounded-xs border border-hairline bg-canvas px-4 py-8 text-center">
                  <Database
                    aria-hidden="true"
                    className="mx-auto mb-2 h-5 w-5 text-ink-muted"
                    strokeWidth={1.5}
                  />
                  <p className="text-xs font-medium text-ink">No vaults registered</p>
                  <p className="mt-1 text-label text-ink-muted">
                    Create a new encrypted vault or open an existing `.finnca` file.
                  </p>
                </div>
              ) : (
                <div className="max-h-80 space-y-2 overflow-y-auto pr-0.5">
                  {vaults.map((vault) => {
                    const isActive = vault.id === activeVaultId;
                    const isDeletingThis = deletingVaultId === vault.id;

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
                              <span className="truncate text-body font-medium text-ink">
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
                            <Tooltip>
                              <TooltipTrigger
                                type="button"
                                className="mt-1 block max-w-full cursor-help truncate rounded-xs text-left font-mono text-label text-ink-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                              >
                                {vault.filePath}
                              </TooltipTrigger>
                              <TooltipContent className="max-w-[440px] break-all">
                                {vault.filePath}
                              </TooltipContent>
                            </Tooltip>
                            <p className="mt-1 font-mono text-caption text-ink-muted tabular-nums">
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
                              variant="ghost"
                              size="xs"
                              aria-label={`Rename ${vault.name}`}
                              leftIcon={<Pencil className="h-3 w-3" />}
                              onClick={() =>
                                renamingVaultId === vault.id
                                  ? cancelRenameVault()
                                  : startRenameVault(vault)
                              }
                            >
                              Rename
                            </Button>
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

                        {renamingVaultId === vault.id && (
                          <form
                            onSubmit={(event) => {
                              event.preventDefault();
                              void handleConfirmRename(vault);
                            }}
                            className="mt-3 space-y-2 border-t border-hairline pt-3"
                          >
                            <div className="flex items-center gap-2">
                              <Input
                                aria-label={`New name for ${vault.name}`}
                                inputSize="sm"
                                value={renameDraft}
                                onChange={(event) => setRenameDraft(event.target.value)}
                                invalid={Boolean(renameError)}
                                aria-describedby={
                                  renameError ? `rename-vault-error-${vault.id}` : undefined
                                }
                                disabled={isRenaming}
                                containerClassName="flex-1"
                              />
                              <Button
                                type="submit"
                                variant="primary"
                                size="xs"
                                loading={isRenaming}
                              >
                                Save
                              </Button>
                              <Button
                                type="button"
                                variant="ghost"
                                size="xs"
                                onClick={cancelRenameVault}
                                disabled={isRenaming}
                              >
                                Cancel
                              </Button>
                            </div>
                            <FieldError id={`rename-vault-error-${vault.id}`}>
                              {renameError}
                            </FieldError>
                          </form>
                        )}

                        {isDeletingThis && (
                          <VaultDeleteForm
                            vault={vault}
                            deletePassword={deletePassword}
                            deleteConfirmName={deleteConfirmName}
                            deleteError={deleteError}
                            isDeleting={isDeleting}
                            onPasswordChange={setDeletePassword}
                            onConfirmNameChange={setDeleteConfirmName}
                            onCancel={cancelDeleteVault}
                            onConfirm={() => void handleConfirmDelete(vault)}
                          />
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
