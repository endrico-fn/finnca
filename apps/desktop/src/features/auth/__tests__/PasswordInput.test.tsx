import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { PasswordInput, PasswordStrengthMeter } from "@/features/auth/PasswordInput";
import { evaluatePasswordStrength } from "@/features/auth/passwordStrength";

describe("PasswordInput", () => {
  it("defaults to current-password and toggles visibility with an accessible button", async () => {
    const user = userEvent.setup();
    render(<PasswordInput id="passphrase" aria-label="Master passphrase" />);

    const input = screen.getByLabelText("Master passphrase");
    expect(input).toHaveAttribute("type", "password");
    expect(input).toHaveAttribute("autocomplete", "current-password");

    const toggle = screen.getByRole("button", { name: "Show password" });
    expect(toggle).toHaveAttribute("aria-pressed", "false");

    await user.click(toggle);
    expect(input).toHaveAttribute("type", "text");
    const hideToggle = screen.getByRole("button", { name: "Hide password" });
    expect(hideToggle).toHaveAttribute("aria-pressed", "true");

    await user.click(hideToggle);
    expect(input).toHaveAttribute("type", "password");
  });

  it("honors an explicit new-password autocomplete for registration", () => {
    render(
      <PasswordInput id="new-passphrase" autoComplete="new-password" aria-label="New passphrase" />,
    );

    expect(screen.getByLabelText("New passphrase")).toHaveAttribute("autocomplete", "new-password");
  });

  it("surfaces Caps Lock while typing and clears it on blur", () => {
    render(<PasswordInput id="passphrase" aria-label="Master passphrase" />);

    const input = screen.getByLabelText("Master passphrase");
    const capsLockEvent = new KeyboardEvent("keydown", { key: "a", bubbles: true });
    Object.defineProperty(capsLockEvent, "getModifierState", {
      value: (key: string) => key === "CapsLock",
    });

    fireEvent(input, capsLockEvent);
    expect(screen.getByRole("status")).toHaveTextContent("Caps Lock");

    fireEvent.blur(input);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });
});

describe("PasswordStrengthMeter", () => {
  it("exposes score and hints via progressbar and live status semantics", () => {
    const result = evaluatePasswordStrength("short");
    render(<PasswordStrengthMeter password="short" />);

    const progressbar = screen.getByRole("progressbar", { name: "Password strength" });
    expect(progressbar).toHaveAttribute("aria-valuemin", "0");
    expect(progressbar).toHaveAttribute("aria-valuemax", "4");
    expect(progressbar).toHaveAttribute("aria-valuenow", String(result.score));
    expect(progressbar).toHaveAttribute("aria-valuetext", result.label);

    const status = screen.getByRole("status");
    expect(status).toHaveAttribute("aria-live", "polite");
    expect(status).toHaveTextContent(result.label);
    for (const hint of result.hints) {
      expect(
        screen.getByText(new RegExp(hint.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))),
      ).toBeInTheDocument();
    }
  });

  it("renders all hints for a minimum-length but weak password", () => {
    const result = evaluatePasswordStrength("aaaaaaaa");
    expect(result.hints.length).toBeGreaterThan(1);
    render(<PasswordStrengthMeter password="aaaaaaaa" />);

    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", String(result.score));
    expect(screen.getByText(result.hints.join(" · "))).toBeInTheDocument();
  });
});
