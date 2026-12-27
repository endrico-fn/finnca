import { AlertTriangle, Check, Database, FolderCog, KeyRound, Lock, Plus } from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { formatLockReason } from "@/components/shell/navigation";
import {
  Button,
  FieldError,
  FieldLabel,
  Status,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui";
import { commands, type LockReason, type VaultSummary_Serialize } from "@/lib/bindings";
import { cn } from "@/lib/cn";
import { formatFinncaError } from "@/lib/format";
import { queryClient } from "@/lib/queryClient";
import { useSessionStore } from "@/stores/sessionStore";
import { useUiStore } from "@/stores/uiStore";
import { type AuthSpecRow, AuthSplitLayout } from "./AuthSplitLayout";
import { PasswordInput } from "./PasswordInput";

export interface UnlockVaultProps {
  lockReason?: LockReason | null;
  className?: string;
}

const UNLOCK_SPECS: readonly AuthSpecRow[] = [
  { label: "ENCRYPTION", value: "SQLCipher AES-256", accent: true },
  { label: "MEMORY", value: "Session cache purged" },
  { label: "VAULT FILE", value: "Local encrypted container" },
];

function shortenVaultPath(filePath: string): string {
  const normalized = filePath.replaceAll("\\", "/");
  const segments = normalized.split("/").filter((segment) => segment.length > 0);
  if (segments.length <= 3) {
    return filePath;
  }
  return `…/${segments.slice(-2).join("/")}`;
}

function formatLastOpened(isoTimestamp: string | null): string {
  if (!isoTimestamp) {
    return "Never opened";
  }
  const parsed = new Date(isoTimestamp);
  if (Number.isNaN(parsed.getTime())) {
    return isoTimestamp;
  }
  const year = parsed.getUTCFullYear();
  const month = String(parsed.getUTCMonth() + 1).padStart(2, "0");
  const day = String(parsed.getUTCDate()).padStart(2, "0");
  const hours = String(parsed.getUTCHours()).padStart(2, "0");
  const minutes = String(parsed.getUTCMinutes()).padStart(2, "0");
  return `${year}-${month}-${day} ${hours}:${minutes} UTC`;
}

export function UnlockVault({ lockReason, className }: UnlockVaultProps) {
  const vaults = useSessionStore((state) => state.vaults);
  const activeVaultId = useSessionStore((state) => state.activeVaultId);
  const storeLockReason = useSessionStore((state) => state.lockReason);
  const setActiveVaultId = useSessionStore((state) => state.setActiveVaultId);
  const setUnlocked = useSessionStore((state) => state.setUnlocked);
  const setStatus = useSessionStore((state) => state.setStatus);
  const setVaultManagerOpen = useUiStore((state) => state.setVaultManagerOpen);

  const resolvedReason = lockReason !== undefined ? lockReason : storeLockReason;
  const activeVault = vaults.find((vault) => vault.id === activeVaultId) ?? vaults[0] ?? null;

  const [password, setPassword] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [cooldownSeconds, setCooldownSeconds] = useState(0);
  const [isUnlocking, setIsUnlocking] = useState(false);
  const [shaking, setShaking] = useState(false);
  const [shakeCount, setShakeCount] = useState(0);
  const passwordInputRef = useRef<HTMLInputElement>(null);

  const targetVaultId = activeVault?.id;
  const targetFileExists = Boolean(activeVault?.fileExists);

  useEffect(() => {
    setPassword("");
    setErrorMessage(null);
    setCooldownSeconds(0);
    setShakeCount(0);
    if (targetVaultId && targetFileExists) {
      passwordInputRef.current?.focus();
    }
  }, [targetVaultId, targetFileExists]);

  useEffect(() => {
    if (cooldownSeconds <= 0) {
      return;
    }
    const timer = window.setInterval(() => {
      setCooldownSeconds((prev) => {
        if (prev <= 1) {
          setErrorMessage(null);
          return 0;
        }
        return prev - 1;
      });
    }, 1_000);
    return () => window.clearInterval(timer);
  }, [cooldownSeconds]);

  useEffect(() => {
    if (
      !isUnlocking &&
      errorMessage !== null &&
      shakeCount > 0 &&
      targetVaultId &&
      targetFileExists
    ) {
      passwordInputRef.current?.focus();
      passwordInputRef.current?.select();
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
        } else if (
          result.error.code === "StorageError" &&
          /too many failed unlock attempts/i.test(result.error.details.message)
        ) {
          const waitMatch = result.error.details.message.match(/(\d+)\s*s/i);
          const waitSecs = waitMatch ? Math.max(1, Number.parseInt(waitMatch[1] ?? "2", 10)) : 2;
          setCooldownSeconds(waitSecs);
          setErrorMessage(
            `Too many failed unlock attempts. Please wait ${waitSecs}s before trying again.`,
          );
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
      } catch {}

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

  const statusBlock = (
    <div className="flex items-center gap-2 rounded-xs border border-hairline bg-canvas px-3 py-2">
      <Lock aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-accent" strokeWidth={1.5} />
      <span className="font-mono text-label leading-snug text-ink-secondary">
        {formatLockReason(resolvedReason)}
      </span>
    </div>
  );

  const vaultSelector =
    vaults.length > 1 ? (
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <span className="font-mono text-caption font-medium uppercase tracking-[0.12em] text-ink-muted">
            Registered Vaults
          </span>
          <span className="font-mono text-caption text-ink-muted tabular-nums">
            {vaults.length}
          </span>
        </div>
        <fieldset
          aria-label="Registered vaults"
          className="m-0 max-h-44 min-w-0 space-y-1.5 overflow-y-auto border-0 p-0 pr-0.5"
        >
          {vaults.map((vault) => {
            const selected = activeVault?.id === vault.id;
            return (
              <button
                key={vault.id}
                type="button"
                aria-pressed={selected}
                onClick={() => {
                  setActiveVaultId(vault.id);
                  if (vault.fileExists) {
                    window.requestAnimationFrame(() => {
                      passwordInputRef.current?.focus();
                    });
                  }
                }}
                className={cn(
                  "flex w-full items-center justify-between gap-2 rounded-xs border px-2.5 py-2 text-left transition-colors cursor-pointer",
                  selected
                    ? "border-accent-border bg-elevated text-ink"
                    : "border-hairline bg-canvas text-ink-secondary hover:border-hairline-strong hover:bg-hover hover:text-ink",
                )}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span
                      aria-hidden="true"
                      className={cn(
                        "h-1.5 w-1.5 shrink-0 rounded-full",
                        !vault.fileExists
                          ? "bg-negative"
                          : selected
                            ? "bg-accent"
                            : "bg-ink-subtle",
                      )}
                    />
                    <span className="truncate text-xs font-medium">{vault.name}</span>
                  </div>
                  <p className="mt-0.5 truncate pl-3 font-mono text-caption text-ink-muted">
                    {shortenVaultPath(vault.filePath)}
                  </p>
                </div>
                {!vault.fileExists ? (
                  <span className="shrink-0 font-mono text-micro uppercase text-negative">
                    Missing
                  </span>
                ) : selected ? (
                  <Check aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-accent" />
                ) : null}
              </button>
            );
          })}
        </fieldset>
      </div>
    ) : undefined;

  const asideFooter = (
    <div className="grid grid-cols-2 gap-2">
      <Button
        type="button"
        variant="secondary"
        size="sm"
        leftIcon={<FolderCog className="h-3.5 w-3.5" />}
        onClick={() => setVaultManagerOpen(true)}
        className="w-full"
      >
        Manage Vaults
      </Button>

      <Button
        type="button"
        variant="ghost"
        size="sm"
        leftIcon={<Plus className="h-3.5 w-3.5" />}
        onClick={() => setStatus("register")}
        className="w-full"
      >
        New Vault
      </Button>
    </div>
  );

  return (
    <AuthSplitLayout
      eyebrow="LOCKED WORKSPACE"
      statusBlock={statusBlock}
      vaultSelector={vaultSelector}
      specs={UNLOCK_SPECS}
      asideFooter={asideFooter}
      className={className}
    >
      <div className="finnca-enter-fade space-y-5">
        <div className="space-y-3">
          <p className="font-mono text-caption font-medium uppercase tracking-[0.14em] text-accent">
            SESSION AUTHENTICATION
          </p>

          <div className="rounded-xs border border-hairline bg-surface p-4">
            <div className="flex items-center justify-between gap-3">
              <div className="flex min-w-0 items-center gap-2.5">
                <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-xs border border-hairline-strong bg-canvas text-accent">
                  <Database aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={1.5} />
                </div>
                <h1 className="truncate text-base font-semibold tracking-tight text-ink">
                  {activeVault ? activeVault.name : "No Active Vault"}
                </h1>
              </div>

              <Status
                tone={fileMissing ? "negative" : "neutral"}
                label={fileMissing ? "FILE MISSING" : "LOCKED"}
              />
            </div>

            {activeVault ? (
              <dl className="mt-3 space-y-1.5 border-t border-hairline pt-2.5 font-mono text-label">
                <div className="flex items-baseline justify-between gap-4">
                  <dt className="shrink-0 uppercase tracking-[0.06em] text-ink-muted">Path</dt>
                  <dd className="min-w-0 text-right text-ink-secondary">
                    <Tooltip>
                      <TooltipTrigger
                        type="button"
                        className="inline-block max-w-full cursor-help truncate rounded-xs text-right align-bottom focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                      >
                        {shortenVaultPath(activeVault.filePath)}
                      </TooltipTrigger>
                      <TooltipContent className="max-w-[420px] break-all">
                        {activeVault.filePath}
                      </TooltipContent>
                    </Tooltip>
                  </dd>
                </div>
                <div className="flex items-baseline justify-between gap-4">
                  <dt className="shrink-0 uppercase tracking-[0.06em] text-ink-muted">
                    Last opened
                  </dt>
                  <dd className="truncate text-right text-ink-secondary tabular-nums">
                    {formatLastOpened(activeVault.lastOpenedAt)}
                  </dd>
                </div>
              </dl>
            ) : (
              <p className="mt-2.5 border-t border-hairline pt-2.5 text-xs text-ink-muted">
                Create or open a `.finnca` vault file to continue.
              </p>
            )}
          </div>
        </div>

        {fileMissing && (
          <div
            role="alert"
            className="flex items-start justify-between gap-3 rounded-xs border border-negative-border bg-negative-subtle p-3.5 text-xs text-negative"
          >
            <div className="flex items-start gap-2.5">
              <AlertTriangle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
              <div>
                <p className="font-medium">Vault file missing on disk</p>
                <p className="mt-0.5 text-label leading-relaxed text-ink-secondary">
                  The registered `.finnca` file could not be located. Switch vaults or re-import the
                  vault file from Vault Manager.
                </p>
              </div>
            </div>
            <Button
              type="button"
              variant="secondary"
              size="xs"
              onClick={() => setVaultManagerOpen(true)}
              className="shrink-0"
            >
              Open Vault Manager
            </Button>
          </div>
        )}

        <form
          onSubmit={(event) => void handleSubmit(event)}
          noValidate
          onAnimationEnd={() => setShaking(false)}
          className={cn("space-y-4", shaking && "finnca-shake")}
        >
          <div className="space-y-1.5">
            <FieldLabel htmlFor="unlock-master-password" required>
              Master Passphrase
            </FieldLabel>
            <PasswordInput
              ref={passwordInputRef}
              id="unlock-master-password"
              autoComplete="current-password"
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
              aria-describedby={errorMessage ? "unlock-master-password-error" : undefined}
              disabled={!activeVault || fileMissing || isUnlocking || cooldownSeconds > 0}
            />
            <FieldError id="unlock-master-password-error">
              {cooldownSeconds > 0
                ? `Too many failed unlock attempts. Please wait ${cooldownSeconds}s before trying again.`
                : errorMessage}
            </FieldError>
          </div>

          <Button
            type="submit"
            variant="primary"
            loading={isUnlocking}
            disabled={!activeVault || fileMissing || cooldownSeconds > 0}
            leftIcon={<KeyRound className="h-3.5 w-3.5" />}
            className="h-9 w-full"
          >
            {cooldownSeconds > 0 ? `Wait ${cooldownSeconds}s...` : "Unlock Vault"}
          </Button>
        </form>
      </div>
    </AuthSplitLayout>
  );
}
