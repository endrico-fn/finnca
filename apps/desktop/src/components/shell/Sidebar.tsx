import { PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { LayoutGroup, motion } from "motion/react";
import { useState } from "react";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui";
import { cn } from "@/lib/cn";
import { SPRING_PANEL } from "@/lib/motion";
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
  const [tooltipOpen, setTooltipOpen] = useState(false);

  return (
    <Tooltip
      open={collapsed && tooltipOpen}
      onOpenChange={(next) => setTooltipOpen(collapsed ? next : false)}
    >
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={item.label}
          aria-current={isActive ? "page" : undefined}
          onClick={onSelect}
          className={cn(
            "group relative flex h-8 w-full items-center rounded-xs px-2.5 text-xs transition-colors duration-150 ease-[var(--ease-smooth)] cursor-pointer",
            isActive
              ? "bg-active font-medium text-ink"
              : "font-normal text-ink-secondary hover:bg-hover hover:text-ink",
          )}
        >
          {isActive && (
            <motion.span
              layoutId="sidebar-active-indicator"
              transition={SPRING_PANEL}
              aria-hidden="true"
              className="absolute top-1.5 bottom-1.5 left-0 w-[2px] bg-accent"
            />
          )}

          <Icon
            aria-hidden="true"
            strokeWidth={1.5}
            className={cn(
              "h-4 w-4 shrink-0 transition-colors duration-150 ease-[var(--ease-smooth)]",
              isActive ? "text-accent" : "text-ink-muted group-hover:text-ink-secondary",
            )}
          />

          <span
            aria-hidden={collapsed}
            className={cn(
              "ml-2.5 flex min-w-0 flex-1 items-center justify-between gap-2 overflow-hidden whitespace-nowrap transition-opacity duration-150 ease-[var(--ease-smooth)]",
              collapsed ? "pointer-events-none opacity-0" : "opacity-100",
            )}
          >
            <span className="truncate">{item.label}</span>
            <span className="shrink-0 font-mono text-caption tracking-wider text-ink-subtle tabular-nums">
              G {item.chordKey}
            </span>
          </span>
        </button>
      </TooltipTrigger>
      <TooltipContent side="right" shortcut={item.shortcut}>
        {item.label}
      </TooltipContent>
    </Tooltip>
  );
}

export function Sidebar({ className }: SidebarProps) {
  const activeRoute = useUiStore((state) => state.activeRoute);
  const sidebarCollapsed = useUiStore((state) => state.sidebarCollapsed);
  const setActiveRoute = useUiStore((state) => state.setActiveRoute);
  const closeAccountRegister = useUiStore((state) => state.closeAccountRegister);
  const toggleSidebar = useUiStore((state) => state.toggleSidebar);
  const [collapseTooltipOpen, setCollapseTooltipOpen] = useState(false);

  const primaryItems = SHELL_NAV_ITEMS.filter((item) => item.section === "primary");
  const footerItems = SHELL_NAV_ITEMS.filter((item) => item.section === "footer");

  const handleSelectRoute = (route: typeof activeRoute) => {
    if (route === "accounts") {
      closeAccountRegister();
    }
    setActiveRoute(route);
  };

  const collapseLabel = sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar";

  return (
    <TooltipProvider>
      <LayoutGroup id="finnca-sidebar-nav">
        <aside
          aria-label="Workspace sidebar"
          className={cn(
            "relative flex shrink-0 flex-col justify-between overflow-hidden border-r border-hairline bg-surface select-none transition-[width] duration-200 ease-[var(--ease-smooth)]",
            sidebarCollapsed
              ? "w-[var(--spacing-sidebar-collapsed)]"
              : "w-[var(--spacing-sidebar)]",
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
                onSelect={() => handleSelectRoute(item.route)}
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
                onSelect={() => handleSelectRoute(item.route)}
              />
            ))}

            <Tooltip
              open={sidebarCollapsed && collapseTooltipOpen}
              onOpenChange={(next) => setCollapseTooltipOpen(sidebarCollapsed ? next : false)}
            >
              <TooltipTrigger asChild>
                <button
                  type="button"
                  aria-label={collapseLabel}
                  onClick={toggleSidebar}
                  className="flex h-8 w-full items-center overflow-hidden rounded-xs px-2.5 text-xs text-ink-muted transition-colors duration-150 ease-[var(--ease-smooth)] hover:bg-hover hover:text-ink cursor-pointer"
                >
                  {sidebarCollapsed ? (
                    <PanelLeftOpen
                      aria-hidden="true"
                      strokeWidth={1.5}
                      className="h-4 w-4 shrink-0"
                    />
                  ) : (
                    <PanelLeftClose
                      aria-hidden="true"
                      strokeWidth={1.5}
                      className="h-4 w-4 shrink-0"
                    />
                  )}
                  <span
                    aria-hidden={sidebarCollapsed}
                    className={cn(
                      "ml-2.5 flex min-w-0 flex-1 items-center justify-between gap-2 overflow-hidden whitespace-nowrap transition-opacity duration-150 ease-[var(--ease-smooth)]",
                      sidebarCollapsed ? "pointer-events-none opacity-0" : "opacity-100",
                    )}
                  >
                    <span className="truncate">Collapse Rail</span>
                    <span className="shrink-0 font-mono text-caption tracking-wider text-ink-subtle tabular-nums">
                      ^B
                    </span>
                  </span>
                </button>
              </TooltipTrigger>
              <TooltipContent side="right" shortcut={["Ctrl", "B"]}>
                {collapseLabel}
              </TooltipContent>
            </Tooltip>
          </div>
        </aside>
      </LayoutGroup>
    </TooltipProvider>
  );
}
