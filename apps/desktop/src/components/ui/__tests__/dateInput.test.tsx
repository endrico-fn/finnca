import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { DateInput } from "../DateInput";

function ControlledDateInput({ initialValue = "2026-03-15" }: { initialValue?: string }) {
  const [value, setValue] = useState(initialValue);
  return (
    <DateInput
      id="test-date"
      ariaLabel="Entry Date"
      value={value}
      onValueChange={setValue}
      clearable
    />
  );
}

describe("DateInput", () => {
  it("supports direct keyboard entry and calendar popover selection", async () => {
    const user = userEvent.setup();
    render(<ControlledDateInput />);

    const input = screen.getByLabelText("Entry Date");
    expect(input).toHaveValue("2026-03-15");

    await user.click(screen.getByRole("button", { name: "Open calendar for Entry Date" }));
    expect(screen.getByText("March 2026")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Next month" }));
    expect(screen.getByText("April 2026")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "20" }));
    expect(input).toHaveValue("2026-04-20");

    await user.clear(input);
    await user.type(input, "2026-05-01");
    expect(input).toHaveValue("2026-05-01");

    await user.click(screen.getByRole("button", { name: "Clear Entry Date" }));
    expect(input).toHaveValue("");
  });

  it("supports roving keyboard navigation across days and months", async () => {
    const user = userEvent.setup();
    render(<ControlledDateInput />);

    const input = screen.getByLabelText("Entry Date");
    await user.click(screen.getByRole("button", { name: "Open calendar for Entry Date" }));
    expect(document.activeElement).toHaveTextContent("15");

    await user.keyboard("{ArrowRight}");
    expect(document.activeElement).toHaveTextContent("16");
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toHaveTextContent("23");

    await user.keyboard("{PageDown}");
    expect(screen.getByText("April 2026")).toBeInTheDocument();
    expect(document.activeElement).toHaveTextContent("23");

    await user.keyboard("{Enter}");
    expect(input).toHaveValue("2026-04-23");
  });
});
