import { render, screen } from "@testing-library/react";
import { describe, it, vi } from "vitest";
import { Button, ConfirmDialog, FieldError, FieldLabel, SegmentedControl } from "@/components/ui";
import { PasswordInput, PasswordStrengthMeter } from "@/features/auth/PasswordInput";
import { expectNoA11yViolations } from "@/test/a11y";

describe("accessibility regression checks", () => {
  it("passes axe for a labeled auth form surface", async () => {
    const { container } = render(
      <form>
        <FieldLabel htmlFor="vault-passphrase" required hint="At least 8 characters">
          Master Passphrase
        </FieldLabel>
        <PasswordInput
          id="vault-passphrase"
          autoComplete="current-password"
          invalid
          aria-describedby="vault-passphrase-error"
          placeholder="Enter passphrase"
        />
        <FieldError id="vault-passphrase-error">Passphrase is required</FieldError>
        <PasswordStrengthMeter password="finnca-passphrase" />
        <SegmentedControl
          ariaLabel="Entry kind"
          value="Expense"
          onValueChange={() => {}}
          options={[
            { value: "Expense", label: "Expense" },
            { value: "Income", label: "Income" },
            { value: "Transfer", label: "Transfer" },
          ]}
        />
        <Button type="submit" variant="primary">
          Unlock Vault
        </Button>
      </form>,
    );

    await expectNoA11yViolations(container);
  });

  it("passes axe for an open confirmation dialog", async () => {
    const { baseElement } = render(
      <ConfirmDialog
        open
        onOpenChange={vi.fn()}
        title="Delete Account"
        description="Permanently delete this unused account? This action cannot be undone."
        onConfirm={vi.fn()}
      />,
    );

    await screen.findByRole("dialog");
    await expectNoA11yViolations(baseElement);
  });
});
