import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import {
  AccountPathDisplay,
  AccountPathPicker,
  Badge,
  InspectorDrawer,
  TagInput,
} from "@/components/ui";
import type { AccountListItem, TagItem } from "@/lib/bindings";

const SAMPLE_ACCOUNTS: AccountListItem[] = [
  {
    id: "acc-1",
    path: "Assets:Bank:BCA",
    accountType: "Asset",
    currencyCode: "IDR",
    description: "Primary checking account",
    isSystem: false,
    isPlaceholder: false,
    cashFlowActivity: "Operating",
    isCashEquivalent: true,
    isArchived: false,
    childCount: 0,
    createdAt: "2026-01-01T00:00:00Z",
    balances: [],
    rollupBalances: [],
    rollupBaseTotalMinor: null,
    postingCount: 12,
    lastActivityDate: "2026-03-01",
  },
  {
    id: "acc-2",
    path: "Assets:Bank:Wise:USD",
    accountType: "Asset",
    currencyCode: "USD",
    description: "International USD wallet",
    isSystem: false,
    isPlaceholder: false,
    cashFlowActivity: "Operating",
    isCashEquivalent: true,
    isArchived: false,
    childCount: 0,
    createdAt: "2026-01-01T00:00:00Z",
    balances: [],
    rollupBalances: [],
    rollupBaseTotalMinor: null,
    postingCount: 4,
    lastActivityDate: "2026-03-02",
  },
  {
    id: "acc-3",
    path: "Expenses:Business:Cloud:AWS",
    accountType: "Expense",
    currencyCode: null,
    description: "Production infrastructure hosting",
    isSystem: false,
    isPlaceholder: false,
    cashFlowActivity: "Operating",
    isCashEquivalent: false,
    isArchived: false,
    childCount: 0,
    createdAt: "2026-01-01T00:00:00Z",
    balances: [],
    rollupBalances: [],
    rollupBaseTotalMinor: null,
    postingCount: 2,
    lastActivityDate: null,
  },
  {
    id: "acc-4",
    path: "Assets:Bank:OldClosed",
    accountType: "Asset",
    currencyCode: "IDR",
    description: "Archived legacy account",
    isSystem: false,
    isPlaceholder: false,
    cashFlowActivity: "Operating",
    isCashEquivalent: true,
    isArchived: true,
    childCount: 0,
    createdAt: "2026-01-01T00:00:00Z",
    balances: [],
    rollupBalances: [],
    rollupBaseTotalMinor: null,
    postingCount: 0,
    lastActivityDate: null,
  },
  {
    id: "acc-5",
    path: "Trading:FX:USD",
    accountType: "Trading",
    currencyCode: "USD",
    description: "System FX trading bridge",
    isSystem: true,
    isPlaceholder: false,
    cashFlowActivity: "Operating",
    isCashEquivalent: false,
    isArchived: false,
    childCount: 0,
    createdAt: "2026-01-01T00:00:00Z",
    balances: [],
    rollupBalances: [],
    rollupBaseTotalMinor: null,
    postingCount: 1,
    lastActivityDate: null,
  },
];

const SAMPLE_TAGS: TagItem[] = [
  { id: "tag-1", name: "travel", colorToken: "info" },
  { id: "tag-2", name: "reimbursable", colorToken: "accent" },
  { id: "tag-3", name: "tax-deductible", colorToken: "positive" },
];

describe("AccountPathDisplay", () => {
  it("renders flat slash-separated typographic path without any tree roles", () => {
    const { container } = render(
      <AccountPathDisplay path="Assets:Bank:BCA" showRootBadge compact />,
    );

    expect(container.querySelector('[title="Assets:Bank:BCA"]')).toBeInTheDocument();
    expect(screen.getByText("Assets")).toBeInTheDocument();
    expect(screen.getByText("Bank")).toBeInTheDocument();
    expect(screen.getByText("BCA")).toBeInTheDocument();
    expect(screen.queryByRole("tree")).not.toBeInTheDocument();
    expect(screen.queryByRole("treeitem")).not.toBeInTheDocument();
  });

  it("handles default layout, single-segment paths, and empty paths cleanly", () => {
    const { rerender } = render(<AccountPathDisplay path="Assets:Cash" />);
    expect(screen.getByText("Assets")).toBeInTheDocument();
    expect(screen.getByText("Cash")).toBeInTheDocument();

    rerender(<AccountPathDisplay path="Assets" />);
    expect(screen.getByText("Assets")).toBeInTheDocument();

    rerender(<AccountPathDisplay path="" />);
    expect(screen.getByText("—")).toBeInTheDocument();
  });
});

describe("AccountPathPicker", () => {
  it("filters by a:b:bca and selects Assets:Bank:BCA via keyboard with zero tree elements", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    const scrollIntoViewMock = vi.fn();
    const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = scrollIntoViewMock;

    try {
      render(
        <AccountPathPicker
          accounts={SAMPLE_ACCOUNTS}
          value=""
          onValueChange={onValueChange}
          ariaLabel="Source account"
        />,
      );

      const trigger = screen.getByRole("button", { name: "Source account" });
      await user.click(trigger);

      const listbox = screen.getByRole("listbox");
      expect(trigger).toHaveAttribute("aria-controls", listbox.id);

      expect(screen.queryByText("OldClosed")).not.toBeInTheDocument();
      expect(screen.queryByText("Trading")).not.toBeInTheDocument();
      expect(screen.getByText("MULTI")).toBeInTheDocument();

      expect(screen.queryByRole("tree")).not.toBeInTheDocument();
      expect(screen.queryAllByRole("treeitem")).toHaveLength(0);

      const searchInput = screen.getByRole("combobox", { name: /filter accounts/i });
      expect(searchInput).toHaveAttribute("aria-controls", listbox.id);

      await user.type(searchInput, "a:b:bca");

      const options = screen.getAllByRole("option");
      expect(options).toHaveLength(1);
      expect(options[0]).toHaveTextContent(/Assets.*Bank.*BCA/);

      await user.keyboard("{ArrowDown}{Enter}");

      expect(onValueChange).toHaveBeenCalledWith("acc-1");
      expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
      expect(scrollIntoViewMock).toHaveBeenCalledWith({ block: "nearest" });
    } finally {
      HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
    }
  });

  it("respects allowedTypes, excludeAccountIds, and Escape dismissal", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();

    render(
      <AccountPathPicker
        accounts={SAMPLE_ACCOUNTS}
        value="acc-2"
        onValueChange={onValueChange}
        allowedTypes={["Asset"]}
        excludeAccountIds={["acc-2"]}
        ariaLabel="Destination account"
      />,
    );

    const trigger = screen.getByRole("button", { name: "Destination account" });
    expect(trigger).toHaveTextContent(/Assets.*Bank.*Wise.*USD/);

    await user.click(trigger);
    expect(screen.getAllByRole("option")).toHaveLength(1);
    expect(screen.queryByText("AWS")).not.toBeInTheDocument();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(onValueChange).not.toHaveBeenCalled();
  });
});

describe("InspectorDrawer", () => {
  it("renders content when open and calls onClose on Escape", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();

    const { rerender } = render(
      <InspectorDrawer
        open={false}
        onClose={onClose}
        title="Assets:Bank:BCA"
        subtitle="IDR · Primary checking"
        badge={<Badge tone="accent">ASSET</Badge>}
      >
        <div>Drawer body content</div>
      </InspectorDrawer>,
    );

    expect(screen.queryByText("Drawer body content")).not.toBeInTheDocument();

    rerender(
      <InspectorDrawer
        open
        onClose={onClose}
        title="Assets:Bank:BCA"
        subtitle="IDR · Primary checking"
        badge={<Badge tone="accent">ASSET</Badge>}
      >
        <div>Drawer body content</div>
      </InspectorDrawer>,
    );

    expect(screen.getByText("Assets:Bank:BCA")).toBeInTheDocument();
    expect(screen.getByText("IDR · Primary checking")).toBeInTheDocument();
    expect(screen.getByText("ASSET")).toBeInTheDocument();
    expect(screen.getByText("Drawer body content")).toBeInTheDocument();

    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: /close/i }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("keeps drawer open when Escape dismisses a nested AccountPathPicker", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();

    render(
      <InspectorDrawer open onClose={onClose} title="Edit Posting">
        <AccountPathPicker
          accounts={SAMPLE_ACCOUNTS}
          value="acc-1"
          onValueChange={vi.fn()}
          ariaLabel="Nested account picker"
        />
      </InspectorDrawer>,
    );

    await user.click(screen.getByRole("button", { name: "Nested account picker" }));
    expect(screen.getByRole("listbox")).toBeInTheDocument();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe("TagInput", () => {
  it("adds tags via Enter or comma, deduplicates case-insensitively, and removes last tag via Backspace", async () => {
    const user = userEvent.setup();
    let tags: string[] = [];
    const handleChange = vi.fn((next: string[]) => {
      tags = next;
    });

    const { rerender } = render(
      <TagInput value={tags} onChange={handleChange} suggestions={SAMPLE_TAGS} id="entry-tags" />,
    );

    const input = screen.getByRole("textbox");

    await user.type(input, "  travel  {Enter}");
    expect(handleChange).toHaveBeenLastCalledWith(["travel"]);
    rerender(
      <TagInput value={tags} onChange={handleChange} suggestions={SAMPLE_TAGS} id="entry-tags" />,
    );

    await user.type(input, "TRAVEL{Enter}");
    expect(handleChange).toHaveBeenCalledTimes(1);

    await user.type(input, "business,");
    expect(handleChange).toHaveBeenLastCalledWith(["travel", "business"]);
    rerender(
      <TagInput value={tags} onChange={handleChange} suggestions={SAMPLE_TAGS} id="entry-tags" />,
    );

    await user.type(input, "reim");
    await user.click(screen.getByRole("button", { name: /\+?\s*reimbursable/i }));
    expect(handleChange).toHaveBeenLastCalledWith(["travel", "business", "reimbursable"]);
    rerender(
      <TagInput value={tags} onChange={handleChange} suggestions={SAMPLE_TAGS} id="entry-tags" />,
    );

    await user.keyboard("{Backspace}");
    expect(handleChange).toHaveBeenLastCalledWith(["travel", "business"]);
    rerender(
      <TagInput value={tags} onChange={handleChange} suggestions={SAMPLE_TAGS} id="entry-tags" />,
    );

    await user.click(screen.getByRole("button", { name: "Remove tag travel" }));
    expect(handleChange).toHaveBeenLastCalledWith(["business"]);
  });
});
