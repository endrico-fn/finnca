import {
  BarChart3,
  BookOpen,
  Coins,
  FolderTree,
  LayoutDashboard,
  type LucideIcon,
  Settings,
  Target,
} from "lucide-react";
import type { LockReason } from "@/lib/bindings";
import type { AppRoute } from "@/stores/uiStore";

export interface ShellNavItem {
  route: AppRoute;
  label: string;
  chordKey: string;
  shortcut: [string, string];
  icon: LucideIcon;
  section: "primary" | "footer";
}

/** Canonical navigation routes shared by the Sidebar rail and Command Palette. */
export const SHELL_NAV_ITEMS: readonly ShellNavItem[] = [
  {
    route: "overview",
    label: "Overview",
    chordKey: "O",
    shortcut: ["G", "O"],
    icon: LayoutDashboard,
    section: "primary",
  },
  {
    route: "ledger",
    label: "Ledger",
    chordKey: "L",
    shortcut: ["G", "L"],
    icon: BookOpen,
    section: "primary",
  },
  {
    route: "accounts",
    label: "Accounts",
    chordKey: "A",
    shortcut: ["G", "A"],
    icon: FolderTree,
    section: "primary",
  },
  {
    route: "reports",
    label: "Reports",
    chordKey: "R",
    shortcut: ["G", "R"],
    icon: BarChart3,
    section: "primary",
  },
  {
    route: "planning",
    label: "Planning",
    chordKey: "P",
    shortcut: ["G", "P"],
    icon: Target,
    section: "primary",
  },
  {
    route: "currencies",
    label: "Currencies",
    chordKey: "C",
    shortcut: ["G", "C"],
    icon: Coins,
    section: "primary",
  },
  {
    route: "settings",
    label: "Settings",
    chordKey: "S",
    shortcut: ["G", "S"],
    icon: Settings,
    section: "footer",
  },
];

const LOCK_REASON_LABELS: Record<LockReason, string> = {
  Manual: "Locked manually",
  Timeout: "Locked automatically after inactivity",
  SystemSuspend: "Locked automatically on system suspend",
  Switched: "Locked after switching active vault",
  Deleted: "Active vault was deleted",
};

/** Maps a backend `LockReason` enum to a concise English status subtitle. */
export function formatLockReason(reason: LockReason | null): string {
  if (!reason) {
    return "Vault session is locked";
  }
  return LOCK_REASON_LABELS[reason];
}
