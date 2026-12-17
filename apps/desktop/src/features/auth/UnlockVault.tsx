import { AlertTriangle, Database, FolderCog, KeyRound, Plus } from "lucide-react";
import { motion } from "motion/react";
import { type FormEvent, useEffect, useRef, useState } from "react";
import {
  Badge,
  Button,
  FieldError,
  FieldLabel,
  Panel,
  PanelBody,
  PanelHeader,
} from "@/components/ui";
import { commands, type VaultSummary_Serialize } from "@/lib/bindings";
import { cn } from "@/lib/cn";
import { formatFinncaError } from "@/lib/format";
import { EASE_OUT_EXPO } from "@/lib/motion";
import { queryClient } from "@/lib/queryClient";
import { useSessionStore } from "@/stores/sessionStore";
import { useUiStore } from "@/stores/uiStore";
import { PasswordInput } from "./PasswordInput";

export interface UnlockVaultProps {
  className?: string;
}

/**
 * Returning-user vault unlock card rendered inside `LockCurtain`. Verifies the
 * master passphrase over Tauri IPC and shakes horizontally on invalid entry.
 */
export function UnlockVault({ className }: UnlockVaultProps) {
  const vaults = useSessionStore((state) => state.vaults);
  const activeVaultId = useSessionStore((state) => state.activeVaultId);
  const setUnlocked = useSessionStore((state) => state.setUnlocked);
  const setStatus = useSessionStore((state) => state.setStatus);
  const setVaultManagerOpen = useUiStore((state) => state.setVaultManagerOpen);

  const activeVault = vaults.find((vault) => vault.id === activeVaultId) ?? vaults[0] ?? null;

  const [password, setPassword] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isUnlocking, setIsUnlocking] = useState(false);
  const [shaking, setShaking] = useState(false);
  const [shakeCount, setShakeCount] = useState(0);
  const passwordInputRef = useRef<HTMLInputElement>(null);

  const targetVaultId = activeVault?.id;
  const targetFileExists = Boolean(activeVault?.fileExists);

  useEffect(() => {
    setPassword("");
    setErrorMessage(null);
    setShakeCount(0);
    if (targetVaultId && targetFileExists) {
      passwordInputRef.current?.focus();
    }
  }, [targetVaultId, targetFileExists]);

  useEffect(() => {
    if (
      !isUnlocking &&
      errorMessage !== null &&
      shakeCount > 0 &&
      targetVaultId &&
      targetFileExists
    ) {
      passwordInputRef.current?.focus();
    }
  }, [isUnlocking, errorMessage, shakeCount, targetVaultId, targetFileExists]);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!activeVault?.fileExists) {
      return;
    }

    if (password.length === 0) {
      setErrorMessage("Enter your master passphrase.");
      setShaking(true);
      setShakeCount((prev) => prev + 1);
      return;
    }

    setErrorMessage(null);
    setIsUnlocking(true);
    try {
      const result = await commands.unlockVault(activeVault.id, password);
      if (result.status === "error") {
        if (result.error.code === "InvalidPassphrase") {
          setErrorMessage("Invalid master passphrase. Please check your entry and try again.");
          setShaking(true);
          setShakeCount((prev) => prev + 1);
        } else {
          setErrorMessage(formatFinncaError(result.error));
        }
        return;
      }

      let updatedVaults: VaultSummary_Serialize[] | undefined;
      try {
        const listRes = await commands.listVaults();
        if (listRes?.status === "ok") {
          updatedVaults = listRes.data;
        }
      } catch {
        // Proceed with unlock using existing registry snapshot if refresh fails.
      }

      setPassword("");
      queryClient.clear();
      useUiStore.getState().resetTransientUi();
      setUnlocked(result.data, updatedVaults);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "Failed to unlock vault.");
    } finally {
      setIsUnlocking(false);
    }
  };

  const fileMissing = activeVault !== null && !activeVault.fileExists;

  return (
    <div className={cn("w-full", className)}>
      <Panel>
        <PanelHeader
          title={
            <span className="inline-flex items-center gap-2">
              <Database aria-hidden="true" className="h-3.5 w-3.5 text-accent" strokeWidth={1.5} />
              <span>{activeVault ? activeVault.name : "No Active Vault"}</span>
            </span>
          }
          description={
            activeVault ? (
              <span title={activeVault.filePath} className="block truncate font-mono text-[11px]">
                {activeVault.filePath}
              </span>
            ) : (
              "Create or open a .finnca vault file to continue."
            )
          }
          actions={
            activeVault ? (
              <Badge tone={fileMissing ? "negative" : "accent"} mono size="xs">
                {fileMissing ? "MISSING" : "AES-256"}
              </Badge>
            ) : null
          }
        />

        <PanelBody>
          {fileMissing && (
            <div
              role="alert"
              className="mb-4 flex items-start gap-2 rounded-xs border border-negative-border bg-negative-subtle px-3 py-2 text-xs text-negative"
            >
              <AlertTriangle aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <div>
                <p className="font-medium">Vault file missing on disk</p>
                <p className="mt-0.5 text-[11px] text-ink-secondary">
                  The file at the registered path could not be found. Use Manage Vaults to switch
                  vaults or locate the `.finnca` file.
                </p>
              </div>
            </div>
          )}

          <form onSubmit={(event) => void handleSubmit(event)} noValidate className="space-y-4">
            <motion.div
              animate={shaking ? { x: [0, -6, 6, -4, 4, 0] } : { x: 0 }}
              transition={{ duration: 0.28, ease: EASE_OUT_EXPO }}
              onAnimationComplete={() => setShaking(false)}
              className="space-y-1.5"
            >
              <FieldLabel htmlFor="unlock-master-password" required>
                Master Password
              </FieldLabel>
              <PasswordInput
                ref={passwordInputRef}
                id="unlock-master-password"
                autoFocus
                value={password}
                onChange={(event) => {
                  setPassword(event.target.value);
                  if (errorMessage) {
                    setErrorMessage(null);
                  }
                }}
                placeholder="Enter master passphrase"
                invalid={Boolean(errorMessage)}
                disabled={!activeVault || fileMissing || isUnlocking}
              />
              <FieldError>{errorMessage}</FieldError>
            </motion.div>

            <Button
              type="submit"
              variant="primary"
              loading={isUnlocking}
              disabled={!activeVault || fileMissing}
              leftIcon={<KeyRound className="h-3.5 w-3.5" />}
              className="w-full"
            >
              Unlock Vault
            </Button>
          </form>
        </PanelBody>
      </Panel>

      <div className="mt-3 flex items-center justify-between gap-2 px-1">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          leftIcon={<FolderCog className="h-3.5 w-3.5" />}
          onClick={() => setVaultManagerOpen(true)}
        >
          Manage Vaults
        </Button>

        <Button
          type="button"
          variant="ghost"
          size="sm"
          leftIcon={<Plus className="h-3.5 w-3.5" />}
          onClick={() => setStatus("register")}
        >
          Create New Vault
        </Button>
      </div>
    </div>
  );
}
