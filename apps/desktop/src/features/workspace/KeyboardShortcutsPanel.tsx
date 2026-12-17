import { Keyboard } from "lucide-react";
import { Panel, PanelBody, PanelHeader } from "@/components/ui";

interface ShortcutItem {
  keys: string[];
  action: string;
  context: string;
}

const SHORTCUT_GROUPS: ReadonlyArray<{
  group: string;
  items: readonly ShortcutItem[];
}> = [
  {
    group: "Global Workspace",
    items: [
      { keys: ["Ctrl", "K"], action: "Open / close Command Palette", context: "Unlocked" },
      { keys: ["Ctrl", "L"], action: "Lock active vault immediately", context: "Unlocked" },
      {
        keys: ["Ctrl", "Shift", "P"],
        action: "Toggle Privacy Mode masking",
        context: "Unlocked",
      },
      { keys: ["Ctrl", "B"], action: "Collapse / expand navigation rail", context: "Unlocked" },
    ],
  },
  {
    group: "Journal & Ledger Capture",
    items: [
      { keys: ["N"], action: "Open New Journal Entry modal", context: "Any workbench" },
      {
        keys: ["Shift", "J"],
        action: "Toggle Quick Entry / Split Journal mode",
        context: "New Entry Modal",
      },
      { keys: ["Ctrl", "Enter"], action: "Post active journal entry", context: "New Entry Modal" },
    ],
  },
  {
    group: "Navigation Chords",
    items: [
      { keys: ["G", "O"], action: "Go to Overview cockpit", context: "Chord" },
      { keys: ["G", "L"], action: "Go to Double-Entry Ledger", context: "Chord" },
      { keys: ["G", "A"], action: "Go to Chart of Accounts", context: "Chord" },
      { keys: ["G", "R"], action: "Go to Financial Statements & Reports", context: "Chord" },
      { keys: ["G", "P"], action: "Go to Planning (Budgets & Scheduled)", context: "Chord" },
      { keys: ["G", "C"], action: "Go to Currencies & FX Desk", context: "Chord" },
      { keys: ["G", "S"], action: "Go to Vault Settings", context: "Chord" },
    ],
  },
];

/**
 * Utilitarian keyboard shortcut cheatsheet organized by global, journal, and chord bindings.
 */
export function KeyboardShortcutsPanel() {
  return (
    <Panel>
      <PanelHeader
        title={
          <span className="inline-flex items-center gap-2">
            <Keyboard aria-hidden="true" className="h-4 w-4 text-accent" />
            <span>Keyboard Shortcuts</span>
          </span>
        }
        description="Keyboard-first workspace navigation and rapid ledger entry bindings (use Cmd instead of Ctrl on macOS)."
      />
      <PanelBody className="space-y-4">
        {SHORTCUT_GROUPS.map((section) => (
          <div key={section.group} className="space-y-1.5">
            <h3 className="font-mono text-[10px] font-medium uppercase tracking-[0.08em] text-ink-muted">
              {section.group}
            </h3>
            <div className="divide-y divide-hairline rounded-xs border border-hairline bg-canvas">
              {section.items.map((item) => (
                <div
                  key={item.keys.join("+")}
                  className="flex items-center justify-between gap-3 px-3 py-2 text-xs"
                >
                  <div className="min-w-0 flex-1">
                    <span className="font-medium text-ink">{item.action}</span>
                    <span className="ml-2 font-mono text-[10px] text-ink-muted">
                      ({item.context})
                    </span>
                  </div>
                  <span className="inline-flex shrink-0 items-center gap-1">
                    {item.keys.map((keyLabel, idx) => (
                      <span
                        key={`${item.action}-${keyLabel}`}
                        className="inline-flex items-center gap-1"
                      >
                        {idx > 0 && (
                          <span className="font-mono text-[10px] text-ink-subtle">+</span>
                        )}
                        <kbd className="inline-flex h-5 min-w-5 items-center justify-center rounded-xs border border-hairline-strong bg-surface px-1.5 font-mono text-[10px] leading-none text-ink">
                          {keyLabel}
                        </kbd>
                      </span>
                    ))}
                  </span>
                </div>
              ))}
            </div>
          </div>
        ))}
      </PanelBody>
    </Panel>
  );
}
