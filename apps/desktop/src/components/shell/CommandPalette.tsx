import {
  Database,
  Eye,
  EyeOff,
  FolderPlus,
  Lock,
  type LucideIcon,
  PanelLeft,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
} from "lucide-react";
import {
  type KeyboardEvent,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui";
import { performManualLock } from "@/hooks/useSessionBridge";
import { commands } from "@/lib/bindings";
import { cn } from "@/lib/cn";
import { formatFinncaError } from "@/lib/format";
import { platformShortcutKeys } from "@/lib/platform";
import { useSessionStore } from "@/stores/sessionStore";
import { useUiStore } from "@/stores/uiStore";
import { useUpdaterStore } from "@/stores/updaterStore";
import { SHELL_NAV_ITEMS } from "./navigation";

export interface CommandPaletteProps {
  onLock?: () => void | Promise<void>;
}

interface PaletteCommandItem {
  id: string;
  group: "Navigation" | "Actions";
  label: string;
  keywords: string;
  shortcut?: string[];
  icon: LucideIcon;
  execute: () => void | Promise<void>;
}

async function runVaultIntegrityAudit(): Promise<void> {
  const pushToast = useUiStore.getState().pushToast;
  try {
    const result = await commands.auditVaultIntegrity();
    if (useSessionStore.getState().status !== "unlocked") {
      return;
    }
    if (result.status === "error") {
      pushToast({
        tone: "negative",
        title: "Integrity audit failed",
        description: formatFinncaError(result.error),
      });
      return;
    }

    const report = result.data;
    const allOk = report.cipherOk && report.sqliteOk && report.trialBalanceOk;
    let description = `SQLCipher ${report.cipherVersion} HMAC, SQLite B-tree, and double-entry trial balance checks passed.`;
    if (report.details.length > 0) {
      description = report.details.join(" · ");
    } else if (!report.trialBalanceOk && report.driftCurrencies.length > 0) {
      description = `Trial balance drift detected for: ${report.driftCurrencies.join(", ")}.`;
    }
    pushToast({
      tone: allOk ? "positive" : "warning",
      title: allOk ? "Vault integrity verified" : "Vault integrity warnings detected",
      description,
    });
  } catch {
    if (useSessionStore.getState().status !== "unlocked") {
      return;
    }
    pushToast({
      tone: "negative",
      title: "Integrity audit unavailable",
      description: "Unable to run integrity audit outside an active vault runtime.",
    });
  }
}

export function CommandPalette({ onLock }: CommandPaletteProps) {
  const open = useUiStore((state) => state.commandPaletteOpen);
  const privacyMode = useUiStore((state) => state.privacyMode);
  const setCommandPaletteOpen = useUiStore((state) => state.setCommandPaletteOpen);
  const setActiveRoute = useUiStore((state) => state.setActiveRoute);
  const closeAccountRegister = useUiStore((state) => state.closeAccountRegister);
  const togglePrivacyMode = useUiStore((state) => state.togglePrivacyMode);
  const toggleSidebar = useUiStore((state) => state.toggleSidebar);
  const setVaultManagerOpen = useUiStore((state) => state.setVaultManagerOpen);
  const requestQuickEntry = useUiStore((state) => state.requestQuickEntry);
  const requestCreateAccount = useUiStore((state) => state.requestCreateAccount);

  const [query, setQuery] = useState("");
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const optionRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const skipCloseFocusRestoreRef = useRef(false);
  const listboxId = useId();

  useEffect(() => {
    if (open) {
      setQuery("");
      setHighlightedId(null);
      window.requestAnimationFrame(() => {
        inputRef.current?.focus();
      });
    }
  }, [open]);

  const items = useMemo<PaletteCommandItem[]>(() => {
    const navItems: PaletteCommandItem[] = SHELL_NAV_ITEMS.map((item) => ({
      id: `nav:${item.route}`,
      group: "Navigation",
      label: item.label,
      keywords: `navigate go to ${item.label} ${item.route}`,
      shortcut: item.shortcut,
      icon: item.icon,
      execute: () => {
        if (item.route === "accounts") {
          closeAccountRegister();
        }
        setActiveRoute(item.route);
      },
    }));

    const actionItems: PaletteCommandItem[] = [
      {
        id: "action:new-journal-entry",
        group: "Actions",
        label: "New Journal Entry",
        keywords: "new journal entry quick capture expense income transfer",
        shortcut: ["N"],
        icon: Plus,
        execute: () => {
          requestQuickEntry();
        },
      },
      {
        id: "action:create-account",
        group: "Actions",
        label: "Create Account",
        keywords: "new create add account chart",
        icon: FolderPlus,
        execute: () => {
          requestCreateAccount();
        },
      },
      {
        id: "action:lock",
        group: "Actions",
        label: "Lock Vault",
        keywords: "lock vault security session",
        shortcut: ["Ctrl", "L"],
        icon: Lock,
        execute: () => {
          if (onLock) {
            return onLock();
          }
          return performManualLock();
        },
      },
      {
        id: "action:privacy",
        group: "Actions",
        label: "Toggle Privacy Mode",
        keywords: "privacy mask hide balances amounts blur",
        shortcut: ["Ctrl", "Shift", "P"],
        icon: privacyMode ? Eye : EyeOff,
        execute: () => {
          togglePrivacyMode();
        },
      },
      {
        id: "action:sidebar",
        group: "Actions",
        label: "Toggle Sidebar Rail",
        keywords: "collapse expand sidebar navigation rail",
        shortcut: ["Ctrl", "B"],
        icon: PanelLeft,
        execute: () => {
          toggleSidebar();
        },
      },
      {
        id: "action:vault-manager",
        group: "Actions",
        label: "Manage Vaults",
        keywords: "switch create delete register vault",
        icon: Database,
        execute: () => {
          setVaultManagerOpen(true);
        },
      },
      {
        id: "action:integrity-audit",
        group: "Actions",
        label: "Run Vault Integrity Audit",
        keywords: "audit integrity sqlcipher sqlite hmac verify check",
        icon: ShieldCheck,
        execute: () => runVaultIntegrityAudit(),
      },
      {
        id: "action:check-updates",
        group: "Actions",
        label: "Check for Updates",
        keywords: "update upgrade version release check install",
        icon: RefreshCw,
        execute: () => useUpdaterStore.getState().checkForUpdates({ silent: false }),
      },
    ];

    return [...navItems, ...actionItems];
  }, [
    closeAccountRegister,
    onLock,
    privacyMode,
    requestCreateAccount,
    requestQuickEntry,
    setActiveRoute,
    setVaultManagerOpen,
    togglePrivacyMode,
    toggleSidebar,
  ]);

  const filteredItems = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    if (!normalized) {
      return items;
    }
    return items.filter(
      (item) =>
        item.label.toLowerCase().includes(normalized) ||
        item.group.toLowerCase().includes(normalized) ||
        item.keywords.toLowerCase().includes(normalized),
    );
  }, [items, query]);

  const resolvedActiveIndex = useMemo(() => {
    if (filteredItems.length === 0) {
      return -1;
    }
    if (highlightedId) {
      const idx = filteredItems.findIndex((item) => item.id === highlightedId);
      if (idx >= 0) {
        return idx;
      }
    }
    return 0;
  }, [filteredItems, highlightedId]);

  const activeItem = resolvedActiveIndex >= 0 ? (filteredItems[resolvedActiveIndex] ?? null) : null;

  const focusOptionByIndex = useCallback(
    (index: number) => {
      const target = filteredItems[index];
      if (!target) {
        return;
      }
      setHighlightedId(target.id);
      optionRefs.current.get(target.id)?.scrollIntoView?.({ block: "nearest" });
    },
    [filteredItems],
  );

  const handleSelectItem = useCallback(
    (item: PaletteCommandItem) => {
      skipCloseFocusRestoreRef.current = true;
      setCommandPaletteOpen(false);
      void item.execute();
    },
    [setCommandPaletteOpen],
  );

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Tab") {
      event.preventDefault();
      return;
    }

    if (filteredItems.length === 0) {
      if (event.key === "Escape") {
        event.preventDefault();
        setCommandPaletteOpen(false);
      }
      return;
    }

    switch (event.key) {
      case "ArrowDown": {
        event.preventDefault();
        const nextIndex =
          resolvedActiveIndex < 0 ? 0 : (resolvedActiveIndex + 1) % filteredItems.length;
        focusOptionByIndex(nextIndex);
        break;
      }
      case "ArrowUp": {
        event.preventDefault();
        const prevIndex =
          resolvedActiveIndex <= 0 ? filteredItems.length - 1 : resolvedActiveIndex - 1;
        focusOptionByIndex(prevIndex);
        break;
      }
      case "Home": {
        event.preventDefault();
        focusOptionByIndex(0);
        break;
      }
      case "End": {
        event.preventDefault();
        focusOptionByIndex(filteredItems.length - 1);
        break;
      }
      case "Enter": {
        if (activeItem) {
          event.preventDefault();
          handleSelectItem(activeItem);
        }
        break;
      }
      case "Escape": {
        event.preventDefault();
        setCommandPaletteOpen(false);
        break;
      }
      default:
        break;
    }
  };

  return (
    <Dialog open={open} onOpenChange={setCommandPaletteOpen}>
      <DialogContent
        size="md"
        showCloseButton={false}
        onCloseAutoFocus={(event) => {
          if (skipCloseFocusRestoreRef.current) {
            skipCloseFocusRestoreRef.current = false;
            event.preventDefault();
          }
        }}
        className="overflow-hidden p-0"
      >
        <DialogTitle className="sr-only">Command Palette</DialogTitle>
        <DialogDescription className="sr-only">
          Search workbench routes and vault security commands.
        </DialogDescription>

        <div className="flex items-center gap-2.5 border-b border-hairline bg-canvas px-3.5 py-2.5">
          <Search
            aria-hidden="true"
            className="h-4 w-4 shrink-0 text-ink-muted"
            strokeWidth={1.5}
          />
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-label="Command search"
            aria-expanded={open}
            aria-controls={listboxId}
            aria-activedescendant={activeItem ? `cmd-option-${activeItem.id}` : undefined}
            aria-autocomplete="list"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setHighlightedId(null);
            }}
            onKeyDown={handleKeyDown}
            placeholder="Type a command or route..."
            className="w-full min-w-0 bg-transparent text-body text-ink placeholder:text-ink-muted focus:outline-none"
          />
          <kbd className="inline-flex h-5 shrink-0 items-center rounded-xs border border-hairline-strong bg-surface px-1.5 font-mono text-caption leading-none text-ink-muted">
            ESC
          </kbd>
        </div>

        <div
          id={listboxId}
          role="listbox"
          aria-label="Command results"
          className="max-h-80 overflow-y-auto p-1.5"
        >
          {filteredItems.length === 0 ? (
            <div className="px-3 py-6 text-center text-xs text-ink-muted">
              No matching commands found.
            </div>
          ) : (
            (["Navigation", "Actions"] as const).map((groupName) => {
              const groupItems = filteredItems.filter((item) => item.group === groupName);
              if (groupItems.length === 0) {
                return null;
              }

              return (
                <div key={groupName} className="mb-1 last:mb-0">
                  <div className="px-2.5 py-1 font-mono text-caption font-medium uppercase tracking-[0.08em] text-ink-muted">
                    {groupName}
                  </div>
                  <div className="flex flex-col gap-0.5">
                    {groupItems.map((item) => {
                      const Icon = item.icon;
                      const isActive = activeItem?.id === item.id;
                      const optionId = `cmd-option-${item.id}`;

                      return (
                        <button
                          key={item.id}
                          id={optionId}
                          ref={(node) => {
                            if (node) {
                              optionRefs.current.set(item.id, node);
                            } else {
                              optionRefs.current.delete(item.id);
                            }
                          }}
                          type="button"
                          tabIndex={-1}
                          role="option"
                          aria-selected={isActive}
                          onMouseEnter={() => setHighlightedId(item.id)}
                          onClick={() => handleSelectItem(item)}
                          className={cn(
                            "flex h-8 w-full items-center justify-between gap-3 rounded-xs px-2.5 text-left text-xs transition-colors duration-micro cursor-pointer",
                            isActive
                              ? "bg-active text-ink"
                              : "text-ink-secondary hover:bg-hover hover:text-ink",
                          )}
                        >
                          <span className="flex min-w-0 items-center gap-2.5">
                            <Icon
                              aria-hidden="true"
                              strokeWidth={1.5}
                              className={cn(
                                "h-3.5 w-3.5 shrink-0",
                                isActive ? "text-accent" : "text-ink-muted",
                              )}
                            />
                            <span className="truncate font-medium">{item.label}</span>
                          </span>

                          {item.shortcut && (
                            <span className="inline-flex shrink-0 items-center gap-0.5">
                              {platformShortcutKeys(item.shortcut).map((keyLabel) => (
                                <kbd
                                  key={`${item.id}-${keyLabel}`}
                                  className="inline-flex h-4 min-w-4 items-center justify-center rounded-xs border border-hairline-strong bg-canvas px-1 font-mono text-caption leading-none text-ink-muted"
                                >
                                  {keyLabel}
                                </kbd>
                              ))}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
