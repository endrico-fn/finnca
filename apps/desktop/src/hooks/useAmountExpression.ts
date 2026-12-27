import { useEffect, useRef, useState } from "react";
import { commands } from "@/lib/bindings";
import { formatFinncaError, formatMinorMoney } from "@/lib/format";
import { formatMinorBigIntMoney, parsePositiveDecimalToMinorBigInt } from "@/lib/money";

const EXPRESSION_OPERATOR_RE = /[+\-*/()]/;
const EVAL_DEBOUNCE_MS = 120;

export interface ExpressionPreviewState {
  formatted: string;
  error: string | null;
}

export interface AmountExpressionOptions {
  enabled?: boolean;
  evaluatePlainDecimals?: boolean;
}

export function useAmountExpression(
  expression: string,
  exponent: number,
  symbol: string,
  options?: AmountExpressionOptions,
): [ExpressionPreviewState | null, () => void] {
  const enabled = options?.enabled ?? true;
  const evaluatePlainDecimals = options?.evaluatePlainDecimals ?? true;
  const [evalPreview, setEvalPreview] = useState<ExpressionPreviewState | null>(null);
  const evalSeqRef = useRef(0);

  useEffect(() => {
    const trimmed = expression.trim();
    if (!enabled || trimmed.length === 0) {
      evalSeqRef.current += 1;
      setEvalPreview(null);
      return;
    }

    if (!EXPRESSION_OPERATOR_RE.test(trimmed)) {
      evalSeqRef.current += 1;
      if (!evaluatePlainDecimals) {
        setEvalPreview(null);
        return;
      }
      const minor = parsePositiveDecimalToMinorBigInt(trimmed, exponent);
      if (minor !== null && minor > 0n) {
        setEvalPreview({
          formatted: formatMinorBigIntMoney(minor, exponent, symbol),
          error: null,
        });
      } else {
        setEvalPreview(null);
      }
      return;
    }

    const requestId = ++evalSeqRef.current;
    const timer = window.setTimeout(() => {
      void commands
        .evaluateAmountExpression(trimmed, exponent)
        .then((result) => {
          if (requestId !== evalSeqRef.current) {
            return;
          }
          if (result.status === "ok") {
            if (result.data.amountMinor <= 0) {
              setEvalPreview({
                formatted: "",
                error: "Amount must be greater than zero.",
              });
            } else {
              setEvalPreview({
                formatted: formatMinorMoney(result.data.amountMinor, exponent, symbol),
                error: null,
              });
            }
          } else {
            setEvalPreview({
              formatted: "",
              error: formatFinncaError(result.error),
            });
          }
        })
        .catch((err: unknown) => {
          if (requestId !== evalSeqRef.current) {
            return;
          }
          setEvalPreview({
            formatted: "",
            error: err instanceof Error ? err.message : "Invalid expression.",
          });
        });
    }, EVAL_DEBOUNCE_MS);

    return () => {
      window.clearTimeout(timer);
    };
  }, [enabled, evaluatePlainDecimals, expression, exponent, symbol]);

  const clearPreview = () => {
    evalSeqRef.current += 1;
    setEvalPreview(null);
  };

  return [evalPreview, clearPreview];
}
