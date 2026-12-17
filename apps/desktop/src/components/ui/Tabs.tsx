import * as TabsPrimitive from "@radix-ui/react-tabs";
import { type ComponentPropsWithRef, createContext, useContext } from "react";
import { cn } from "@/lib/cn";

export type TabsVariant = "segmented" | "underline";

const TabsVariantContext = createContext<TabsVariant>("segmented");

export type TabsProps = ComponentPropsWithRef<typeof TabsPrimitive.Root>;

/**
 * Accessible Radix Tabs root container.
 */
export function Tabs({ className, ...props }: TabsProps) {
  return <TabsPrimitive.Root className={cn("flex flex-col", className)} {...props} />;
}

export interface TabsListProps extends ComponentPropsWithRef<typeof TabsPrimitive.List> {
  variant?: TabsVariant;
}

/**
 * Utilitarian tab strip supporting segmented pill-bar and hairline underline layouts.
 */
export function TabsList({ variant = "segmented", className, children, ...props }: TabsListProps) {
  return (
    <TabsVariantContext.Provider value={variant}>
      <TabsPrimitive.List
        className={cn(
          variant === "segmented"
            ? "inline-flex items-center gap-0.5 rounded-xs border border-hairline bg-canvas p-0.5"
            : "flex items-center gap-4 border-b border-hairline",
          className,
        )}
        {...props}
      >
        {children}
      </TabsPrimitive.List>
    </TabsVariantContext.Provider>
  );
}

export interface TabsTriggerProps extends ComponentPropsWithRef<typeof TabsPrimitive.Trigger> {
  variant?: TabsVariant;
}

/**
 * Individual tab trigger adapting automatically to the enclosing `TabsList` variant.
 */
export function TabsTrigger({ variant, className, ...props }: TabsTriggerProps) {
  const contextVariant = useContext(TabsVariantContext);
  const resolvedVariant = variant ?? contextVariant;

  return (
    <TabsPrimitive.Trigger
      className={cn(
        "inline-flex items-center justify-center gap-1.5 text-xs font-medium whitespace-nowrap select-none transition-colors duration-150 ease-[var(--ease-snappy)] cursor-pointer",
        "text-ink-muted hover:text-ink data-[state=active]:text-ink",
        "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent",
        "disabled:pointer-events-none disabled:opacity-45",
        resolvedVariant === "segmented"
          ? "rounded-xs px-2.5 py-1 data-[state=active]:bg-elevated data-[state=active]:shadow-[inset_0_0_0_1px_var(--color-hairline-strong)]"
          : "relative pb-2 pt-1 after:absolute after:inset-x-0 after:-bottom-px after:h-[2px] after:bg-transparent after:transition-colors after:duration-150 after:ease-[var(--ease-snappy)] data-[state=active]:after:bg-accent",
        className,
      )}
      {...props}
    />
  );
}

export type TabsContentProps = ComponentPropsWithRef<typeof TabsPrimitive.Content>;

/**
 * Tab panel content region with clean focus ring styling.
 */
export function TabsContent({ className, ...props }: TabsContentProps) {
  return (
    <TabsPrimitive.Content
      className={cn("mt-3 focus-visible:outline-none", className)}
      {...props}
    />
  );
}
