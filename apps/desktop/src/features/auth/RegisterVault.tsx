import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, FolderOpen, ShieldCheck } from "lucide-react";
import { motion } from "motion/react";
import { type FormEvent, useMemo, useState } from "react";
import { Badge, Button, Combobox, FieldError, FieldLabel, Input } from "@/components/ui";
import { commands, type StarterTemplate, type VaultSummary_Serialize } from "@/lib/bindings";
import { cn } from "@/lib/cn";
import {
  currenciesCatalogQueryKey,
  fetchCurrenciesFromIpc,
  toCurrencyComboboxOptions,
} from "@/lib/currencies";
import { formatFinncaError } from "@/lib/format";
import { DURATION_BASE, EASE_OUT_EXPO } from "@/lib/motion";
import { queryClient } from "@/lib/queryClient";
import { useSessionStore } from "@/stores/sessionStore";
import { useUiStore } from "@/stores/uiStore";
import { type AuthSpecRow, AuthSplitLayout } from "./AuthSplitLayout";
import { PasswordInput, PasswordStrengthMeter } from "./PasswordInput";
import { MIN_VAULT_PASSWORD_LENGTH } from "./passwordStrength";

export interface RegisterVaultProps {
  onOpenExistingVault?: () => void;
  className?: string;
}

interface TemplateOption {
  value: StarterTemplate;
  title: string;
  badge: string;
  description: string;
}

const REGISTER_SPECS: readonly AuthSpecRow[] = [
  { label: "ENGINE", value: "Double-Entry Zero-Sum" },
  { label: "CIPHER", value: "SQLCipher AES-256", accent: true },
  { label: "KDF", value: "Argon2id" },
  { label: "STORAGE", value: "Local .finnca Vault" },
];

const TEMPLATE_OPTIONS: readonly TemplateOption[] = [
  {
    value: "MinimalStarter",
    title: "Minimal Starter",
    badge: "6 accounts",
    description:
      "Assets:Cash, Assets:Bank, Liabilities:Payable, Equity:Opening-Balances, Income:General, Expenses:General",
  },
  {
    value: "EmptyLedger",
    title: "Empty Ledger",
    badge: "0 accounts",
    description: "Clean blank ledger with zero preset user accounts.",
  },
];

/**
 * First-run and new-vault registration screen creating an encrypted `.finnca` vault
 * with live ISO-4217 currency selection and double-entry chart template seeding.
 */
export function RegisterVault({ onOpenExistingVault, className }: RegisterVaultProps) {
  const vaults = useSessionStore((state) => state.vaults);
  const setUnlocked = useSessionStore((state) => state.setUnlocked);
  const setStatus = useSessionStore((state) => state.setStatus);
  const setVaultManagerOpen = useUiStore((state) => state.setVaultManagerOpen);

  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [baseCurrency, setBaseCurrency] = useState("");
  const [template, setTemplate] = useState<StarterTemplate>("MinimalStarter");
  const [submitted, setSubmitted] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const currenciesQuery = useQuery({
    queryKey: currenciesCatalogQueryKey(null),
    queryFn: fetchCurrenciesFromIpc,
  });

  const currencyOptions = useMemo(
    () => toCurrencyComboboxOptions(currenciesQuery.data ?? []),
    [currenciesQuery.data],
  );

  const trimmedName = name.trim();
  const nameError = submitted && trimmedName.length === 0 ? "Vault name is required." : null;
  const passwordError =
    submitted && Array.from(password).length < MIN_VAULT_PASSWORD_LENGTH
      ? `Master password must be at least ${MIN_VAULT_PASSWORD_LENGTH} characters.`
      : null;
  const hasMismatch = confirmPassword.length > 0 && password !== confirmPassword;
  const confirmError =
    (submitted || hasMismatch) && password !== confirmPassword
      ? "Passwords do not match."
      : submitted && confirmPassword.length === 0
        ? "Confirm your master password."
        : null;
  const currencyError =
    submitted && baseCurrency.length === 0 ? "Select a primary currency." : null;

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSubmitted(true);
    setFormError(null);

    if (
      trimmedName.length === 0 ||
      Array.from(password).length < MIN_VAULT_PASSWORD_LENGTH ||
      password !== confirmPassword ||
      baseCurrency.length === 0
    ) {
      return;
    }

    setIsSubmitting(true);
    try {
      const result = await commands.createVault({
        name: trimmedName,
        password,
        confirmPassword,
        baseCurrency,
        template,
        customDir: null,
      });

      if (result.status === "error") {
        setFormError(formatFinncaError(result.error));
        return;
      }

      let updatedVaults: VaultSummary_Serialize[] | undefined;
      try {
        const listRes = await commands.listVaults();
        if (listRes?.status === "ok") {
          updatedVaults = listRes.data;
        }
      } catch {
        // Keep active session unlocked even if secondary list refresh fails.
      }

      setPassword("");
      setConfirmPassword("");
      queryClient.clear();
      useUiStore.getState().resetTransientUi();
      setUnlocked(result.data, updatedVaults);
    } catch (error) {
      setFormError(
        error instanceof Error ? error.message : "Failed to initialize encrypted vault.",
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleOpenExisting = () => {
    if (onOpenExistingVault) {
      onOpenExistingVault();
    } else {
      setVaultManagerOpen(true);
    }
  };

  const asideFooter = (
    <div className="flex flex-col gap-2">
      <Button
        type="button"
        variant="secondary"
        size="sm"
        leftIcon={<FolderOpen className="h-3.5 w-3.5" />}
        onClick={handleOpenExisting}
        className="w-full justify-start"
      >
        Open existing .finnca file
      </Button>

      {vaults.length > 0 && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          leftIcon={<ArrowLeft className="h-3.5 w-3.5" />}
          onClick={() => setStatus("locked")}
          className="w-full justify-start"
        >
          Back to Unlock
        </Button>
      )}
    </div>
  );

  return (
    <AuthSplitLayout
      eyebrow="VAULT INITIALIZATION"
      specs={REGISTER_SPECS}
      asideFooter={asideFooter}
      className={className}
    >
      <motion.div
        initial={{ opacity: 0, y: 6 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: DURATION_BASE, ease: EASE_OUT_EXPO }}
      >
        <div className="mb-5 border-b border-hairline pb-4">
          <p className="font-mono text-[10px] font-medium uppercase tracking-[0.14em] text-accent">
            {"STEP 01 // NEW VAULT"}
          </p>
          <h1 className="mt-1 text-lg font-semibold tracking-tight text-ink">
            Create Encrypted Vault
          </h1>
          <p className="mt-1 text-xs leading-relaxed text-ink-muted">
            Configure your isolated SQLCipher ledger, reporting currency, and starter chart.
          </p>
        </div>

        <form onSubmit={(event) => void handleSubmit(event)} noValidate className="space-y-4">
          <div className="space-y-2">
            <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
              <div className="space-y-1.5">
                <FieldLabel htmlFor="register-vault-name" required>
                  Vault Name
                </FieldLabel>
                <Input
                  id="register-vault-name"
                  autoFocus
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder="e.g. Personal or Studio"
                  invalid={Boolean(nameError)}
                  disabled={isSubmitting}
                />
                <FieldError>{nameError}</FieldError>
              </div>

              <div className="space-y-1.5">
                <FieldLabel
                  htmlFor="register-base-currency"
                  required
                  hint={
                    currenciesQuery.isLoading ? "Loading..." : `${currencyOptions.length} ISO-4217`
                  }
                >
                  Primary Currency
                </FieldLabel>
                <Combobox
                  id="register-base-currency"
                  ariaLabel="Primary Currency"
                  options={currencyOptions}
                  value={baseCurrency}
                  onValueChange={setBaseCurrency}
                  placeholder={
                    currenciesQuery.isLoading
                      ? "Loading currencies..."
                      : "Select reporting currency..."
                  }
                  searchPlaceholder="Search ISO-4217 code or currency..."
                  emptyMessage="No currencies match your filter"
                  disabled={isSubmitting || currenciesQuery.isLoading || currenciesQuery.isError}
                  invalid={Boolean(currencyError)}
                />
                <FieldError>{currencyError}</FieldError>
              </div>
            </div>

            {currenciesQuery.isError && (
              <div className="flex items-center justify-between gap-2 rounded-xs border border-negative-border bg-negative-subtle px-2.5 py-1.5 text-[11px] text-negative">
                <span>
                  {currenciesQuery.error instanceof Error
                    ? currenciesQuery.error.message
                    : "Failed to load currency catalog."}
                </span>
                <Button
                  size="xs"
                  variant="secondary"
                  onClick={() => void currenciesQuery.refetch()}
                >
                  Retry
                </Button>
              </div>
            )}
          </div>

          <div className="space-y-2.5">
            <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
              <div className="space-y-1.5">
                <FieldLabel
                  htmlFor="register-master-password"
                  required
                  hint={`Min ${MIN_VAULT_PASSWORD_LENGTH} chars`}
                >
                  Master Password
                </FieldLabel>
                <PasswordInput
                  id="register-master-password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder="Create strong passphrase"
                  invalid={Boolean(passwordError)}
                  disabled={isSubmitting}
                />
                <FieldError>{passwordError}</FieldError>
              </div>

              <div className="space-y-1.5">
                <FieldLabel htmlFor="register-confirm-password" required>
                  Confirm Password
                </FieldLabel>
                <PasswordInput
                  id="register-confirm-password"
                  value={confirmPassword}
                  onChange={(event) => setConfirmPassword(event.target.value)}
                  placeholder="Re-enter passphrase"
                  invalid={Boolean(confirmError)}
                  disabled={isSubmitting}
                />
                <FieldError>{confirmError}</FieldError>
              </div>
            </div>

            <PasswordStrengthMeter password={password} />
          </div>

          <div className="space-y-1.5">
            <FieldLabel required>Account Template</FieldLabel>
            <div
              role="radiogroup"
              aria-label="Account Template"
              className="grid grid-cols-1 gap-3 sm:grid-cols-2"
            >
              {TEMPLATE_OPTIONS.map((option) => {
                const selected = template === option.value;
                return (
                  <label
                    key={option.value}
                    className={cn(
                      "relative flex cursor-pointer flex-col gap-1.5 rounded-xs border p-3 transition-colors duration-100",
                      selected
                        ? "border-accent bg-accent-subtle"
                        : "border-hairline-strong bg-surface hover:border-ink-subtle hover:bg-hover",
                      isSubmitting && "pointer-events-none opacity-55",
                    )}
                  >
                    <input
                      type="radio"
                      name="accountTemplate"
                      value={option.value}
                      checked={selected}
                      onChange={() => setTemplate(option.value)}
                      disabled={isSubmitting}
                      className="sr-only"
                    />
                    <span
                      aria-hidden="true"
                      className={cn(
                        "absolute inset-y-0 left-0 w-0.5 transition-colors duration-100",
                        selected ? "bg-accent" : "bg-transparent",
                      )}
                    />
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-ink">{option.title}</span>
                      <Badge tone={selected ? "accent" : "neutral"} mono size="xs">
                        {option.badge}
                      </Badge>
                    </div>
                    <span className="font-mono text-[10.5px] leading-relaxed text-ink-muted">
                      {option.description}
                    </span>
                  </label>
                );
              })}
            </div>
          </div>

          {formError && (
            <div
              role="alert"
              className="rounded-xs border border-negative-border bg-negative-subtle px-3 py-2 text-xs text-negative"
            >
              {formError}
            </div>
          )}

          <Button
            type="submit"
            variant="primary"
            loading={isSubmitting}
            leftIcon={<ShieldCheck className="h-3.5 w-3.5" />}
            className="h-9 w-full"
          >
            Create Encrypted Vault
          </Button>
        </form>
      </motion.div>
    </AuthSplitLayout>
  );
}
