export const MIN_VAULT_PASSWORD_LENGTH = 8;

export type PasswordStrengthScore = 0 | 1 | 2 | 3 | 4;

export type PasswordStrengthLabel = "Too Short" | "Weak" | "Fair" | "Strong" | "Very Strong";

export interface PasswordStrengthResult {
  score: PasswordStrengthScore;
  label: PasswordStrengthLabel;
  hints: string[];
  meetsMinimum: boolean;
}

/**
 * Evaluates vault master passphrase strength (0..4) using length, unique-character
 * diversity, and character-class entropy without sending secrets off-device.
 */
export function evaluatePasswordStrength(password: string): PasswordStrengthResult {
  const length = Array.from(password).length;
  if (length < MIN_VAULT_PASSWORD_LENGTH) {
    const missing = MIN_VAULT_PASSWORD_LENGTH - length;
    return {
      score: 0,
      label: "Too Short",
      meetsMinimum: false,
      hints: [
        length === 0
          ? `Use at least ${MIN_VAULT_PASSWORD_LENGTH} characters`
          : `Add ${missing} more character${missing === 1 ? "" : "s"} (${MIN_VAULT_PASSWORD_LENGTH} minimum)`,
      ],
    };
  }

  const hasLower = /[a-z]/.test(password);
  const hasUpper = /[A-Z]/.test(password);
  const hasDigit = /\d/.test(password);
  const hasSymbol = /[^A-Za-z0-9]/.test(password);
  const classCount = [hasLower, hasUpper, hasDigit, hasSymbol].filter(Boolean).length;
  const uniqueCount = new Set(Array.from(password)).size;

  const hints: string[] = [];
  if (uniqueCount < 4) {
    hints.push("Avoid repeating the same characters");
  }
  if (!hasUpper || !hasLower) {
    hints.push("Mix uppercase and lowercase letters");
  }
  if (!hasDigit && !hasSymbol) {
    hints.push("Include numbers or symbols");
  }
  if (length < 12) {
    hints.push("Use 12+ characters for stronger Argon2id protection");
  }

  if (uniqueCount < 4) {
    return {
      score: 1,
      label: "Weak",
      meetsMinimum: true,
      hints,
    };
  }

  const poolSize =
    (hasLower ? 26 : 0) + (hasUpper ? 26 : 0) + (hasDigit ? 10 : 0) + (hasSymbol ? 32 : 0) || 32;

  const entropyBits = uniqueCount * Math.log2(poolSize) + Math.max(0, length - uniqueCount) * 1.2;

  let score: PasswordStrengthScore;
  let label: PasswordStrengthLabel;

  if (entropyBits >= 90 && (length >= 14 || classCount >= 3)) {
    score = 4;
    label = "Very Strong";
  } else if (entropyBits >= 65) {
    score = 3;
    label = "Strong";
  } else if (entropyBits >= 45) {
    score = 2;
    label = "Fair";
  } else {
    score = 1;
    label = "Weak";
  }

  return {
    score,
    label,
    meetsMinimum: true,
    hints: score === 4 ? [] : hints,
  };
}
