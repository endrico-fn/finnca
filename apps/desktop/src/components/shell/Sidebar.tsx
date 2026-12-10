import { PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { motion } from "motion/react";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui";
import { cn } from "@/lib/cn";
import { useUiStore } from "@/stores/uiStore";
import { SHELL_NAV_ITEMS, type ShellNavItem } from "./navigation";

export interface SidebarProps {
  className?: string;
}

interface SidebarNavButtonProps {
  item: ShellNavItem;
  isActive: boolean;
  collapsed: boolean;
  onSelect: () => void;
}

function SidebarNavButton({ item, isActive, collapsed, onSelect }: SidebarNavButtonProps) {
  const Icon = item.icon;

  const button = (
    <button
      type="button"
      aria-label={item.label}
      aria-current={isActive ? "page" : undefined}
      onClick={onSelect}
      className={cn(
        "group relative flex h-8 w-full items-center rounded-sm text-xs transition-colors duration-100 cursor-pointer",
        collapsed ? "justify-center px-0" : "justify-between px-2.5",
        isActive
          ? "bg-active font-medium text-ink"
          : "font-normal text-ink-secondary hover:bg-hover hover:text-ink",
      )}
    >
      {isActive && (
        <motion.span
          layoutId="sidebar-active-indicator"
          transition={{ duration: 0.16, ease: [0.2, 0.8, 0.2, 1] }}
          aria-hidden="true"
          className="absolute top-1.5 bottom-1.5 left-0 w-[2px] bg-accent"
        />
      )}

      <span className="flex min-w-0 items-center gap-2.5">
        <Icon
          aria-hidden="true"
          strokeWidth={1.5}
          className={cn(
            "h-4 w-4 shrink-0 transition-colors",
            isActive ? "text-accent" : "text-ink-muted group-hover:text-ink-secondary",
          )}
        />
        {!collapsed && <span className="truncate">{item.label}</span>}
      </span>

      {!collapsed && (
        <span className="font-mono text-[10px] tracking-wider text-ink-subtle tabular-nums">
          G {item.chordKey}
        </span>
      )}
    </button>
  );

  if (!collapsed) {
    return button;
  }

  return (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent side="right" shortcut={item.shortcut}>
        {item.label}
      </TooltipContent>
    </Tooltip>
  );
}

/**
 * Collapsible 216px / 52px utilitarian navigation rail with Motion active-route
 * indicator, chord hints, and icon-rail tooltips.
 */
export function Sidebar({ className }: SidebarProps) {
  const activeRoute = useUiStore((state) => state.activeRoute);
  const sidebarCollapsed = useUiStore((state) => state.sidebarCollapsed);
  const setActiveRoute = useUiStore((state) => state.setActiveRoute);
  const toggleSidebar = useUiStore((state) => state.toggleSidebar);

  const primaryItems = SHELL_NAV_ITEMS.filter((item) => item.section === "primary");
  const footerItems = SHELL_NAV_ITEMS.filter((item) => item.section === "footer");

  const collapseLabel = sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar";

  return (
    <TooltipProvider>
      <aside
        aria-label="Workspace sidebar"
        className={cn(
          "relative flex shrink-0 flex-col justify-between border-r border-hairline bg-surface select-none transition-[width] duration-150 ease-snappy",
          sidebarCollapsed ? "w-[52px]" : "w-[216px]",
          className,
        )}
      >
        <nav aria-label="Primary navigation" className="flex flex-col gap-0.5 p-2">
          {primaryItems.map((item) => (
            <SidebarNavButton
              key={item.route}
              item={item}
              isActive={activeRoute === item.route}
              collapsed={sidebarCollapsed}
              onSelect={() => setActiveRoute(item.route)}
            />
          ))}
        </nav>

        <div className="flex flex-col gap-0.5 border-t border-hairline p-2">
          {footerItems.map((item) => (
            <SidebarNavButton
              key={item.route}
              item={item}
              isActive={activeRoute === item.route}
              collapsed={sidebarCollapsed}
              onSelect={() => setActiveRoute(item.route)}
            />
          ))}

          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label={collapseLabel}
                onClick={toggleSidebar}
                className={cn(
                  "flex h-8 w-full items-center rounded-sm text-xs text-ink-muted transition-colors duration-100 hover:bg-hover hover:text-ink cursor-pointer",
                  sidebarCollapsed ? "justify-center px-0" : "justify-between px-2.5",
                )}
              >
                <span className="flex items-center gap-2.5">
                  {sidebarCollapsed ? (
                    <PanelLeftOpen aria-hidden="true" strokeWidth={1.5} className="h-4 w-4" />
                  ) : (
                    <PanelLeftClose aria-hidden="true" strokeWidth={1.5} className="h-4 w-4" />
                  )}
                  {!sidebarCollapsed && <span>Collapse Rail</span>}
                </span>
                {!sidebarCollapsed && (
                  <span className="font-mono text-[10px] tracking-wider text-ink-subtle tabular-nums">
                    ^B
                  </span>
                )}
              </button>
            </TooltipTrigger>
            <TooltipContent side="right" shortcut={["Ctrl", "B"]}>
              {collapseLabel}
            </TooltipContent>
          </Tooltip>
        </div>
      </aside>
    </TooltipProvider>
  );
}
