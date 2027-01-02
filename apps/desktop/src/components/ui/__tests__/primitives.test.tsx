import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  Badge,
  Button,
  Combobox,
  DateInput,
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  FieldError,
  FieldLabel,
  Input,
  Panel,
  PanelBody,
  PanelHeader,
  SegmentedControl,
  Status,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  ToastViewport,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui";
import { useUiStore } from "@/stores/uiStore";

describe("UI primitives and uiStore", () => {
  beforeEach(() => {
    useUiStore.setState({
      activeRoute: "overview",
      sidebarCollapsed: false,
      privacyMode: false,
      commandPaletteOpen: false,
      vaultManagerOpen: false,
      toasts: [],
    });
  });

  it("renders Button variants and blocks clicks when loading", async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();

    render(
      <Button variant="primary" loading onClick={onClick}>
        Unlock Vault
      </Button>,
    );

    const button = screen.getByRole("button", { name: "Unlock Vault" });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("aria-busy", "true");
    await user.click(button);
    expect(onClick).not.toHaveBeenCalled();
  });

  it("renders Panel, Input with FieldLabel/FieldError, Badge, and Status", () => {
    render(
      <Panel>
        <PanelHeader
          title="Vault Configuration"
          actions={
            <Badge tone="accent" mono>
              IDR
            </Badge>
          }
        />
        <PanelBody>
          <FieldLabel htmlFor="passphrase" required hint="Min 8 chars">
            Master Passphrase
          </FieldLabel>
          <Input id="passphrase" type="password" invalid placeholder="Enter passphrase" />
          <FieldError>Passphrase is required</FieldError>
          <Status tone="positive" label="CIPHER OK" />
        </PanelBody>
      </Panel>,
    );

    expect(screen.getByText("Vault Configuration")).toBeInTheDocument();
    expect(screen.getByText("IDR")).toBeInTheDocument();
    expect(screen.getByLabelText(/Master Passphrase/)).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("alert")).toHaveTextContent("Passphrase is required");
    expect(screen.getByText("CIPHER OK")).toBeInTheDocument();
  });

  it("switches Tabs cleanly in segmented and underline variants", async () => {
    const user = userEvent.setup();

    render(
      <Tabs defaultValue="quick">
        <TabsList variant="segmented">
          <TabsTrigger value="quick">Quick Entry</TabsTrigger>
          <TabsTrigger value="split">Split Journal</TabsTrigger>
        </TabsList>
        <TabsContent value="quick">Quick form</TabsContent>
        <TabsContent value="split">Split grid</TabsContent>
      </Tabs>,
    );

    expect(screen.getByText("Quick form")).toBeVisible();
    await user.click(screen.getByRole("tab", { name: "Split Journal" }));
    expect(screen.getByText("Split grid")).toBeVisible();
  });

  it("renders SegmentedControl as a labeled fieldset with pressed buttons", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();

    const { rerender } = render(
      <SegmentedControl
        ariaLabel="Overview view"
        value="charts"
        onValueChange={onValueChange}
        options={[
          { value: "charts", label: "Charts" },
          { value: "budgets", label: "Budgets" },
          { value: "disabled", label: "Disabled", disabled: true },
        ]}
      />,
    );

    const group = screen.getByRole("group", { name: "Overview view" });
    expect(group.tagName).toBe("FIELDSET");
    expect(screen.queryByRole("tab")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Charts" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Budgets" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    expect(screen.getByRole("button", { name: "Disabled" })).toBeDisabled();

    await user.click(screen.getByRole("button", { name: "Budgets" }));
    expect(onValueChange).toHaveBeenCalledWith("budgets");

    rerender(
      <SegmentedControl
        ariaLabel="Overview view"
        value="budgets"
        onValueChange={onValueChange}
        options={[
          { value: "charts", label: "Charts" },
          { value: "budgets", label: "Budgets" },
        ]}
      />,
    );
    expect(screen.getByRole("button", { name: "Budgets" })).toHaveAttribute("aria-pressed", "true");
  });

  it("filters and selects currency options in Combobox", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();

    render(
      <Combobox
        ariaLabel="Base currency"
        value="IDR"
        onValueChange={onValueChange}
        options={[
          {
            value: "IDR",
            badge: "IDR",
            label: "Indonesian Rupiah",
            description: "Rp · 0 decimals",
          },
          {
            value: "USD",
            badge: "USD",
            label: "US Dollar",
            description: "$ · 2 decimals",
          },
          {
            value: "EUR",
            badge: "EUR",
            label: "Euro",
            description: "€ · 2 decimals",
          },
        ]}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Base currency" }));
    const searchInput = screen.getByPlaceholderText("Filter by code or name...");
    await user.type(searchInput, "dollar");
    await user.click(screen.getByRole("option", { name: /US Dollar/ }));
    expect(onValueChange).toHaveBeenCalledWith("USD");
  });

  it("supports keyboard navigation skipping disabled items, scrollIntoView, ARIA wiring, and fresh options stability", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    const scrollIntoViewMock = vi.fn();
    const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = scrollIntoViewMock;

    try {
      const makeOptions = () => [
        { value: "IDR", badge: "IDR", label: "Indonesian Rupiah" },
        { value: "XXX", badge: "XXX", label: "Disabled Currency", disabled: true },
        { value: "USD", badge: "USD", label: "US Dollar" },
        { value: "EUR", badge: "EUR", label: "Euro" },
        { value: "ZZZ", badge: "ZZZ", label: "Disabled Tail", disabled: true },
      ];

      const { rerender } = render(
        <Combobox
          ariaLabel="Currency picker"
          value="IDR"
          onValueChange={onValueChange}
          options={makeOptions()}
        />,
      );

      const trigger = screen.getByRole("button", { name: "Currency picker" });
      await user.click(trigger);

      const listbox = screen.getByRole("listbox");
      const searchInput = screen.getByRole("combobox", { name: "Filter by code or name..." });
      expect(trigger).toHaveAttribute("aria-controls", listbox.id);
      expect(searchInput).toHaveAttribute("aria-controls", listbox.id);

      const idrOption = screen.getByRole("option", { name: /Indonesian Rupiah/ });
      expect(searchInput).toHaveAttribute("aria-activedescendant", idrOption.id);

      await user.keyboard("{ArrowDown}");
      const usdOption = screen.getByRole("option", { name: /US Dollar/ });
      expect(searchInput).toHaveAttribute("aria-activedescendant", usdOption.id);
      expect(scrollIntoViewMock).toHaveBeenCalledWith({ block: "nearest" });

      rerender(
        <Combobox
          ariaLabel="Currency picker"
          value="IDR"
          onValueChange={onValueChange}
          options={makeOptions()}
        />,
      );
      expect(searchInput).toHaveAttribute("aria-activedescendant", usdOption.id);

      await user.keyboard("{End}");
      const eurOption = screen.getByRole("option", { name: /Euro/ });
      expect(searchInput).toHaveAttribute("aria-activedescendant", eurOption.id);

      await user.keyboard("{Home}");
      expect(searchInput).toHaveAttribute("aria-activedescendant", idrOption.id);

      await user.keyboard("{ArrowUp}");
      expect(searchInput).toHaveAttribute("aria-activedescendant", eurOption.id);

      await user.type(searchInput, "disabled");
      expect(searchInput).not.toHaveAttribute("aria-activedescendant");

      await user.clear(searchInput);
      await user.type(searchInput, "dollar");
      const filteredUsd = screen.getByRole("option", { name: /US Dollar/ });
      expect(searchInput).toHaveAttribute("aria-activedescendant", filteredUsd.id);

      await user.keyboard("{Enter}");
      expect(onValueChange).toHaveBeenCalledWith("USD");
      expect(screen.queryByRole("listbox")).not.toBeInTheDocument();

      await user.click(trigger);
      expect(screen.getByRole("option", { name: /Indonesian Rupiah/ })).toBeInTheDocument();
    } finally {
      HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
    }
  });

  it("renders Dialog and Tooltip with zero-flicker motion classes, shortcut pills, and dismissal", async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();

    const { rerender } = render(
      <TooltipProvider>
        <Dialog open onOpenChange={onOpenChange}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Audit Vault</DialogTitle>
              <DialogDescription>Verify SQLCipher page integrity</DialogDescription>
            </DialogHeader>
            <DialogBody>
              <Tooltip open>
                <TooltipTrigger asChild>
                  <Button variant="secondary">Run Check</Button>
                </TooltipTrigger>
                <TooltipContent shortcut={["⌘", "K"]}>Command Palette</TooltipContent>
              </Tooltip>
            </DialogBody>
          </DialogContent>
        </Dialog>
      </TooltipProvider>,
    );

    const dialog = screen.getByRole("dialog");
    expect(dialog).toBeInTheDocument();
    expect(dialog).toHaveAttribute("data-state", "open");
    expect(dialog).toHaveClass("finnca-dialog");
    expect(dialog).toHaveClass("flex-col");
    expect(dialog).not.toHaveClass("h-fit");
    expect(document.querySelector(".finnca-overlay[data-state='open']")).toBeInTheDocument();
    expect(document.querySelector(".finnca-tooltip")).toBeInTheDocument();
    expect(screen.getByText("Audit Vault")).toBeInTheDocument();
    expect(screen.getByText("Command Palette")).toBeInTheDocument();
    expect(screen.getByText("⌘")).toBeInTheDocument();

    rerender(
      <Dialog open onOpenChange={onOpenChange}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Audit Vault</DialogTitle>
            <DialogDescription>Verify SQLCipher page integrity</DialogDescription>
          </DialogHeader>
          <DialogBody>
            <Button variant="secondary">Run Check</Button>
          </DialogBody>
        </DialogContent>
      </Dialog>,
    );

    await user.keyboard("{Escape}");
    expect(onOpenChange).toHaveBeenCalledWith(false);

    onOpenChange.mockClear();
    await user.click(screen.getByRole("button", { name: "Close dialog" }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("renders and dismisses notifications via ToastViewport and resets transient UI", async () => {
    const user = userEvent.setup();

    useUiStore.getState().pushToast({
      id: "t1",
      tone: "positive",
      title: "Vault unlocked",
      description: "SQLCipher session active",
    });
    useUiStore.getState().setCommandPaletteOpen(true);

    render(<ToastViewport autoDismissMs={0} />);

    expect(screen.getByRole("status")).toHaveTextContent("Vault unlocked");
    await user.click(screen.getByRole("button", { name: "Dismiss notification" }));
    expect(useUiStore.getState().toasts).toHaveLength(0);

    useUiStore.getState().pushToast({ tone: "warning", title: "Timeout imminent" });
    useUiStore.getState().openLedgerForAccount("Assets:Bank:BCA");
    useUiStore.getState().resetTransientUi();
    expect(useUiStore.getState().commandPaletteOpen).toBe(false);
    expect(useUiStore.getState().ledgerAccountPrefixFilter).toBeNull();
    expect(useUiStore.getState().toasts).toHaveLength(0);
  });

  it("does not dismiss enclosing Dialog when Escape closes a Combobox or DateInput popover", async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();

    render(
      <Dialog open onOpenChange={onOpenChange}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Nested Popovers</DialogTitle>
            <DialogDescription>Verify Escape closes popover only</DialogDescription>
          </DialogHeader>
          <DialogBody className="space-y-3">
            <Combobox
              ariaLabel="Currency"
              value="USD"
              onValueChange={() => {}}
              options={[
                { value: "USD", label: "US Dollar", badge: "USD" },
                { value: "IDR", label: "Indonesian Rupiah", badge: "IDR" },
              ]}
            />
            <DateInput ariaLabel="Entry date" value="2026-03-15" onValueChange={() => {}} />
          </DialogBody>
        </DialogContent>
      </Dialog>,
    );

    await user.click(screen.getByRole("button", { name: "Currency" }));
    expect(screen.getByRole("listbox")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(onOpenChange).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Open calendar for Entry date" }));
    expect(screen.getByRole("dialog", { name: "Choose date" })).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Choose date" })).not.toBeInTheDocument();
    expect(onOpenChange).not.toHaveBeenCalled();
  });
});
