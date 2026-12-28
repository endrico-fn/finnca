import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, FolderOpen, ShieldCheck } from "lucide-react";
import { type FormEvent, useMemo, useState } from "react";
import { Button, Combobox, FieldError, FieldLabel, Input, SegmentedControl } from "@/components/ui";
import { commands, type StarterTemplate, type VaultSummary_Serialize } from "@/lib/bindings";
import { cn } from "@/lib/cn";
import {
  currenciesCatalogQueryKey,
  fetchCurrenciesFromIpc,
  toCurrencyComboboxOptions,
} from "@/lib/currencies";
import { formatFinncaError } from "@/lib/format";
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

const REGISTER_SPECS: readonly AuthSpecRow[] = [
  { label: "ENGINE", value: "Double-Entry Zero-Sum" },
  { label: "CIPHER", value: "SQLCipher AES-256", accent: true },
  { label: "KDF", value: "Argon2id" },
  { label: "STORAGE", value: "Local .finnca Vault" },
];

const QUICK_CURRENCY_CODES = ["USD", "EUR", "IDR", "SGD", "GBP", "JPY"] as const;

export function RegisterVault({ onOpenExistingVault, className }: RegisterVaultProps) {
  const vaults = useSessionStore((state) => state.vaults);
  const setUnlocked = useSessionStore((state) => state.setUnlocked);
  const setStatus = useSessionStore((state) => state.setStatus);
  const setVaultManagerOpen = useUiStore((state) => state.setVaultManagerOpen);

  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [baseCurrency, setBaseCurrency] = useState("");
  const [template, setTemplate] = useState<StarterTemplate>("StandardUniversal");
  const [customDir, setCustomDir] = useState("");
  const [showCustomDir, setShowCustomDir] = useState(false);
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

  const quickCurrencyCodes = useMemo(() => {
    const available = new Set(currencyOptions.map((option) => option.value));
    return QUICK_CURRENCY_CODES.filter((code) => available.has(code));
  }, [currencyOptions]);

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

    const trimmedCustomDir = customDir.trim();
    setIsSubmitting(true);
    try {
      const result = await commands.createVault({
        name: trimmedName,
        password,
        confirmPassword,
        baseCurrency,
        template,
        customDir: trimmedCustomDir.length > 0 ? trimmedCustomDir : null,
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
      } catch {}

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
      <div className="finnca-enter-fade">
        <div className="mb-5 border-b border-hairline pb-4">
          <p className="font-mono text-caption font-medium uppercase tracking-[0.14em] text-accent">
            NEW VAULT
          </p>
          <h1 className="mt-1 text-lg font-semibold tracking-tight text-ink">
            Create Encrypted Vault
          </h1>
          <p className="mt-1 text-xs leading-relaxed text-ink-muted">
            Configure your isolated SQLCipher ledger and reporting currency.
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
                  aria-describedby={nameError ? "register-vault-name-error" : undefined}
                  disabled={isSubmitting}
                />
                <FieldError id="register-vault-name-error">{nameError}</FieldError>
              </div>

              <div className="space-y-1.5">
                <FieldLabel
                  htmlFor="register-base-currency"
                  required
                  hint={
                    currenciesQuery.isLoading
                      ? "Loading..."
                      : currenciesQuery.isError
                        ? "Unavailable"
                        : `${currencyOptions.length} ISO-4217`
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
                  ariaDescribedBy={currencyError ? "register-base-currency-error" : undefined}
                />
                {quickCurrencyCodes.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1 pt-0.5">
                    {quickCurrencyCodes.map((code) => (
                      <button
                        key={code}
                        type="button"
                        disabled={isSubmitting}
                        aria-pressed={baseCurrency === code}
                        onClick={() => setBaseCurrency(code)}
                        className={cn(
                          "inline-flex min-h-6 cursor-pointer items-center rounded-xs border px-2 font-mono text-caption transition-colors duration-fast focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-45",
                          baseCurrency === code
                            ? "border-accent-border bg-accent-subtle text-accent"
                            : "border-hairline bg-surface text-ink-muted hover:border-hairline-strong hover:text-ink",
                        )}
                      >
                        {code}
                      </button>
                    ))}
                  </div>
                )}
                <FieldError id="register-base-currency-error">{currencyError}</FieldError>
              </div>
            </div>

            {currenciesQuery.isError && (
              <div className="flex items-center justify-between gap-2 rounded-xs border border-negative-border bg-negative-subtle px-2.5 py-1.5 text-label text-negative">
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
                  autoComplete="new-password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder="Create strong passphrase"
                  invalid={Boolean(passwordError)}
                  aria-describedby={passwordError ? "register-master-password-error" : undefined}
                  disabled={isSubmitting}
                />
                <FieldError id="register-master-password-error">{passwordError}</FieldError>
              </div>

              <div className="space-y-1.5">
                <FieldLabel htmlFor="register-confirm-password" required>
                  Confirm Password
                </FieldLabel>
                <PasswordInput
                  id="register-confirm-password"
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(event) => setConfirmPassword(event.target.value)}
                  placeholder="Re-enter passphrase"
                  invalid={Boolean(confirmError)}
                  aria-describedby={confirmError ? "register-confirm-password-error" : undefined}
                  disabled={isSubmitting}
                />
                <FieldError id="register-confirm-password-error">{confirmError}</FieldError>
              </div>
            </div>

            <PasswordStrengthMeter password={password} />
          </div>

          <div className="space-y-1.5">
            <FieldLabel hint="Starter chart of accounts">Account Template</FieldLabel>
            <SegmentedControl
              ariaLabel="Starter account template"
              value={template}
              onValueChange={setTemplate}
              options={[
                { value: "StandardUniversal", label: "Standard Accounts" },
                { value: "EmptyLedger", label: "Empty Ledger" },
              ]}
            />
          </div>

          <div className="space-y-1.5">
            <button
              type="button"
              onClick={() => setShowCustomDir((prev) => !prev)}
              className="cursor-pointer font-mono text-caption uppercase tracking-wider text-ink-muted transition-colors hover:text-accent"
            >
              {showCustomDir
                ? "− Hide custom storage path"
                : "+ Custom vault storage directory (optional)"}
            </button>
            {showCustomDir && (
              <div className="flex items-center gap-2">
                <Input
                  id="register-vault-custom-dir"
                  mono
                  readOnly
                  value={customDir}
                  onClick={() => {
                    if (isSubmitting) {
                      return;
                    }
                    void commands
                      .pickFolder("Select Vault Storage Directory")
                      .then((res) => {
                        if (res.status === "ok" && res.data) {
                          setCustomDir(res.data);
                        }
                      })
                      .catch(() => {});
                  }}
                  placeholder="Click Browse... to select a storage folder"
                  disabled={isSubmitting}
                  containerClassName="flex-1"
                  className="cursor-pointer"
                />
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={isSubmitting}
                  onClick={() => {
                    void commands
                      .pickFolder("Select Vault Storage Directory")
                      .then((res) => {
                        if (res.status === "ok" && res.data) {
                          setCustomDir(res.data);
                        }
                      })
                      .catch(() => {});
                  }}
                >
                  Browse...
                </Button>
                {customDir.length > 0 && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={isSubmitting}
                    onClick={() => setCustomDir("")}
                  >
                    Clear
                  </Button>
                )}
              </div>
            )}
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
      </div>
    </AuthSplitLayout>
  );
}
