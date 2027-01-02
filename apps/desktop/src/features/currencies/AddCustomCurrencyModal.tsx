import { type FormEvent, useEffect, useState } from "react";
import {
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
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui";
import { FX_QUERY_KEY } from "@/features/currencies/queryKeys";
import { commands } from "@/lib/bindings";
import { CURRENCIES_QUERY_KEY } from "@/lib/currencies";
import { formatFinncaError } from "@/lib/format";
import { queryClient } from "@/lib/queryClient";
import { REPORTS_QUERY_KEY } from "@/lib/queryKeys";
import { useUiStore } from "@/stores/uiStore";

export interface AddCustomCurrencyModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

const EXPONENT_OPTIONS = [0, 1, 2, 3, 4, 5, 6, 7, 8] as const;
const CODE_PATTERN = /^[A-Z0-9]{2,10}$/;

function validateCustomCode(raw: string): string | null {
  const code = raw.trim().toUpperCase();
  if (!CODE_PATTERN.test(code) || !/[A-Z]/.test(code)) {
    return "Code must be 2–10 uppercase ASCII characters including at least one letter.";
  }
  return null;
}

export function AddCustomCurrencyModal({ open, onOpenChange }: AddCustomCurrencyModalProps) {
  const pushToast = useUiStore((state) => state.pushToast);

  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [symbol, setSymbol] = useState("");
  const [exponent, setExponent] = useState("2");
  const [submitted, setSubmitted] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      return;
    }
    setCode("");
    setName("");
    setSymbol("");
    setExponent("2");
    setSubmitted(false);
    setIsSubmitting(false);
    setFormError(null);
  }, [open]);

  const codeError = submitted ? validateCustomCode(code) : null;
  const nameError = submitted && name.trim().length === 0 ? "Currency name is required." : null;
  const symbolError =
    submitted && symbol.trim().length === 0 ? "Display symbol is required." : null;

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSubmitted(true);
    setFormError(null);

    const nextCodeError = validateCustomCode(code);
    if (nextCodeError || name.trim().length === 0 || symbol.trim().length === 0) {
      return;
    }

    const parsedExponent = Number(exponent);
    if (!Number.isInteger(parsedExponent) || parsedExponent < 0 || parsedExponent > 8) {
      setFormError("Minor-unit exponent must be between 0 and 8.");
      return;
    }

    setIsSubmitting(true);
    try {
      const normalizedCode = code.trim().toUpperCase();
      const result = await commands.addCustomCurrency({
        code: normalizedCode,
        name: name.trim(),
        symbol: symbol.trim(),
        exponent: parsedExponent,
      });

      if (result.status === "error") {
        setFormError(formatFinncaError(result.error));
        return;
      }

      await Promise.all([
        queryClient.invalidateQueries({ queryKey: CURRENCIES_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: FX_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: REPORTS_QUERY_KEY }),
      ]);

      pushToast({
        tone: "positive",
        title: "Custom currency registered",
        description: `${result.data.code} (${result.data.name}) is now active in this vault.`,
      });
      onOpenChange(false);
    } catch (error) {
      setFormError(error instanceof Error ? error.message : "Failed to register custom currency.");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="sm">
        <form onSubmit={handleSubmit} noValidate className="flex min-h-0 flex-auto flex-col">
          <DialogHeader>
            <DialogTitle>Add Custom Currency</DialogTitle>
            <DialogDescription>
              Register a custom currency, commodity unit, or digital asset with exact minor-unit
              precision.
            </DialogDescription>
          </DialogHeader>

          <DialogBody className="space-y-3.5">
            {formError && (
              <div
                role="alert"
                className="rounded-xs border border-negative-border bg-negative-subtle px-3 py-2 text-xs text-negative"
              >
                {formError}
              </div>
            )}

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <FieldLabel htmlFor="custom-ccy-code" required hint="2–10 chars">
                  Code
                </FieldLabel>
                <Input
                  id="custom-ccy-code"
                  mono
                  value={code}
                  onChange={(event) => setCode(event.target.value.toUpperCase())}
                  placeholder="BTC"
                  maxLength={10}
                  invalid={Boolean(codeError)}
                  aria-describedby={codeError ? "custom-ccy-code-error" : undefined}
                />
                <FieldError id="custom-ccy-code-error">{codeError}</FieldError>
              </div>

              <div className="space-y-1.5">
                <FieldLabel htmlFor="custom-ccy-symbol" required>
                  Symbol
                </FieldLabel>
                <Input
                  id="custom-ccy-symbol"
                  mono
                  value={symbol}
                  onChange={(event) => setSymbol(event.target.value)}
                  placeholder="₿"
                  maxLength={12}
                  invalid={Boolean(symbolError)}
                  aria-describedby={symbolError ? "custom-ccy-symbol-error" : undefined}
                />
                <FieldError id="custom-ccy-symbol-error">{symbolError}</FieldError>
              </div>
            </div>

            <div className="space-y-1.5">
              <FieldLabel htmlFor="custom-ccy-name" required>
                Currency Name
              </FieldLabel>
              <Input
                id="custom-ccy-name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="Bitcoin"
                invalid={Boolean(nameError)}
                aria-describedby={nameError ? "custom-ccy-name-error" : undefined}
              />
              <FieldError id="custom-ccy-name-error">{nameError}</FieldError>
            </div>

            <div className="space-y-1.5">
              <FieldLabel htmlFor="custom-ccy-exponent" required hint="0..8 decimals">
                Minor-Unit Exponent
              </FieldLabel>
              <Select value={exponent} onValueChange={setExponent}>
                <SelectTrigger id="custom-ccy-exponent" aria-label="Minor-Unit Exponent">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {EXPONENT_OPTIONS.map((exp) => (
                    <SelectItem key={exp} value={String(exp)}>
                      <span className="font-mono tabular-nums">
                        {exp} ({exp === 0 ? "whole units" : `10^-${exp}`})
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </DialogBody>

          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={isSubmitting}
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            <Button type="submit" variant="primary" size="sm" loading={isSubmitting}>
              Save Currency
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
