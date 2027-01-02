import { AlertTriangle, Database, Trash2 } from "lucide-react";
import { type FormEvent, useMemo, useState } from "react";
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
  Panel,
  PanelBody,
  PanelHeader,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui";
import { PasswordInput } from "@/features/auth/PasswordInput";
import { commands, type VaultSummary_Serialize } from "@/lib/bindings";
import { formatFinncaError } from "@/lib/format";
import { queryClient } from "@/lib/queryClient";
import { useSessionStore } from "@/stores/sessionStore";
import { useUiStore } from "@/stores/uiStore";

function shortenVaultPath(filePath: string, maxLength = 64): string {
  if (filePath.length <= maxLength) {
    return filePath;
  }
  const keepTail = Math.max(24, Math.floor(maxLength * 0.55));
  const keepHead = Math.max(12, maxLength - keepTail - 1);
  return `${filePath.slice(0, keepHead)}…${filePath.slice(-keepTail)}`;
}

export function VaultDangerZonePanel() {
  const session = useSessionStore((state) => state.session);
  const vaults = useSessionStore((state) => state.vaults);
  const activeVaultId = useSessionStore((state) => state.activeVaultId);

  const [dialogOpen, setDialogOpen] = useState(false);
  const [confirmName, setConfirmName] = useState("");
  const [password, setPassword] = useState("");
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  const activeVault = useMemo(() => {
    const resolvedId = session?.vaultId ?? activeVaultId;
    const fromRegistry = resolvedId ? vaults.find((vault) => vault.id === resolvedId) : undefined;
    if (fromRegistry) {
      return {
        id: fromRegistry.id,
        name: fromRegistry.name,
        filePath: fromRegistry.filePath,
      };
    }
    if (session) {
      return {
        id: session.vaultId,
        name: session.vaultName,
        filePath: session.filePath,
      };
    }
    return null;
  }, [activeVaultId, session, vaults]);

  if (!activeVault) {
    return null;
  }

  const canConfirmDelete = confirmName === activeVault.name && password.length > 0 && !isDeleting;

  const handleOpenChange = (nextOpen: boolean) => {
    if (isDeleting) {
      return;
    }
    setDialogOpen(nextOpen);
    if (!nextOpen) {
      setConfirmName("");
      setPassword("");
      setDeleteError(null);
    }
  };

  const handleConfirmDelete = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canConfirmDelete) {
      return;
    }

    setDeleteError(null);
    setIsDeleting(true);
    try {
      const result = await commands.deleteVault(activeVault.id, password, confirmName);
      if (result.status === "error") {
        setDeleteError(formatFinncaError(result.error));
        return;
      }

      let remainingVaults: VaultSummary_Serialize[] = [];
      try {
        const listResult = await commands.listVaults();
        if (listResult?.status === "ok") {
          remainingVaults = listResult.data;
        }
      } catch {
        remainingVaults = [];
      }

      setConfirmName("");
      setPassword("");
      setDialogOpen(false);
      queryClient.clear();
      useUiStore.getState().resetTransientUi();
      useSessionStore
        .getState()
        .setBootState(
          remainingVaults,
          remainingVaults.length > 0 ? { lockReason: "Deleted" } : undefined,
        );
      useUiStore.getState().pushToast({
        tone: "neutral",
        title: "Vault deleted",
        description: `"${activeVault.name}" was permanently removed from disk and the local registry.`,
      });
    } catch (error) {
      setDeleteError(error instanceof Error ? error.message : "Failed to delete active vault.");
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <>
      <Panel className="border-negative-border">
        <PanelHeader
          title={
            <span className="inline-flex items-center gap-2 text-negative">
              <AlertTriangle aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
              <span>Danger Zone — Delete Active Vault</span>
            </span>
          }
          description="Permanently erase the unlocked encrypted vault file from disk and remove it from the local vault registry."
          actions={
            <Badge tone="negative" mono size="xs">
              IRREVERSIBLE
            </Badge>
          }
        />
        <PanelBody className="flex flex-wrap items-center justify-between gap-4">
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <Database aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-muted" />
              <span className="text-xs font-medium text-ink">{activeVault.name}</span>
              <Tooltip>
                <TooltipTrigger
                  type="button"
                  className="max-w-full cursor-help truncate rounded-xs text-left font-mono text-label text-ink-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                >
                  {shortenVaultPath(activeVault.filePath)}
                </TooltipTrigger>
                <TooltipContent className="max-w-[440px] break-all">
                  {activeVault.filePath}
                </TooltipContent>
              </Tooltip>
            </div>
            <p className="text-label leading-relaxed text-ink-muted">
              This action permanently deletes the SQLCipher database file, all accounts, journal
              entries, FX snapshots, and budgets inside this vault. Export an encrypted backup first
              if you may need this data later.
            </p>
          </div>

          <Button
            type="button"
            variant="danger"
            size="sm"
            leftIcon={<Trash2 className="h-3.5 w-3.5" />}
            onClick={() => setDialogOpen(true)}
          >
            Delete Vault
          </Button>
        </PanelBody>
      </Panel>

      <Dialog open={dialogOpen} onOpenChange={handleOpenChange}>
        <DialogContent size="md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-negative">
              <AlertTriangle aria-hidden="true" className="h-4 w-4 shrink-0" />
              <span>Delete Active Vault</span>
            </DialogTitle>
            <DialogDescription>
              Permanently remove <strong className="font-mono text-ink">{activeVault.name}</strong>{" "}
              and erase its encrypted `.finnca` file from disk. This cannot be undone.
            </DialogDescription>
          </DialogHeader>

          <form
            onSubmit={(event) => void handleConfirmDelete(event)}
            noValidate
            className="flex min-h-0 flex-auto flex-col"
          >
            <DialogBody className="space-y-4">
              <div className="rounded-xs border border-hairline bg-canvas px-3 py-2 font-mono text-label text-ink-muted">
                <Tooltip>
                  <TooltipTrigger
                    type="button"
                    className="block w-full cursor-help truncate rounded-xs text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                  >
                    {activeVault.filePath}
                  </TooltipTrigger>
                  <TooltipContent className="max-w-[440px] break-all">
                    {activeVault.filePath}
                  </TooltipContent>
                </Tooltip>
              </div>

              <div className="space-y-1.5">
                <FieldLabel htmlFor="danger-delete-vault-name" required>
                  {`Type "${activeVault.name}" to confirm`}
                </FieldLabel>
                <Input
                  id="danger-delete-vault-name"
                  inputSize="sm"
                  value={confirmName}
                  onChange={(event) => {
                    setConfirmName(event.target.value);
                    setDeleteError(null);
                  }}
                  placeholder={`Type "${activeVault.name}" to confirm`}
                  disabled={isDeleting}
                />
              </div>

              <div className="space-y-1.5">
                <FieldLabel htmlFor="danger-delete-vault-password" required>
                  Master Passphrase
                </FieldLabel>
                <PasswordInput
                  id="danger-delete-vault-password"
                  inputSize="sm"
                  autoComplete="current-password"
                  value={password}
                  onChange={(event) => {
                    setPassword(event.target.value);
                    setDeleteError(null);
                  }}
                  placeholder="Enter master passphrase"
                  invalid={Boolean(deleteError)}
                  aria-describedby={deleteError ? "danger-delete-vault-error" : undefined}
                  disabled={isDeleting}
                />
              </div>

              <FieldError id="danger-delete-vault-error">{deleteError}</FieldError>
            </DialogBody>

            <DialogFooter>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => handleOpenChange(false)}
                disabled={isDeleting}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                variant="danger"
                size="sm"
                leftIcon={<Trash2 className="h-3.5 w-3.5" />}
                disabled={!canConfirmDelete}
                loading={isDeleting}
              >
                Delete Vault Permanently
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
