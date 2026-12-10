import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  Badge,
  Button,
  Combobox,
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

    await user.click(screen.getByRole("combobox", { name: "Base currency" }));
    const searchInput = screen.getByPlaceholderText("Filter by code or name...");
    await user.type(searchInput, "dollar");
    await user.click(screen.getByRole("option", { name: /US Dollar/ }));
    expect(onValueChange).toHaveBeenCalledWith("USD");
  });

  it("renders Dialog and Tooltip with shortcut pills", () => {
    render(
      <TooltipProvider>
        <Dialog open>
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

    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByText("Audit Vault")).toBeInTheDocument();
    expect(screen.getByText("Command Palette")).toBeInTheDocument();
    expect(screen.getByText("⌘")).toBeInTheDocument();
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
    useUiStore.getState().resetTransientUi();
    expect(useUiStore.getState().commandPaletteOpen).toBe(false);
    expect(useUiStore.getState().toasts).toHaveLength(0);
  });
});
