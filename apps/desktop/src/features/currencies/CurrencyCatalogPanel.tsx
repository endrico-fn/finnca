import { useMutation } from "@tanstack/react-query";
import { Coins, Search } from "lucide-react";
import { useMemo, useState } from "react";
import {
  AlertBanner,
  Badge,
  Button,
  Input,
  LoadingState,
  Panel,
  PanelBody,
  PanelHeader,
  SegmentedControl,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui";
import { expectOk } from "@/lib/api";
import { commands, type VaultCurrencyItem } from "@/lib/bindings";
import { CURRENCIES_QUERY_KEY } from "@/lib/currencies";
import { queryClient } from "@/lib/queryClient";
import { useUiStore } from "@/stores/uiStore";
import { FX_QUERY_KEY } from "./queryKeys";

type CatalogFilterMode = "all" | "active" | "custom";

export interface CurrencyCatalogPanelProps {
  allCurrencies: readonly VaultCurrencyItem[];
  hasLoaded: boolean;
  isLoading: boolean;
  isError: boolean;
  error: unknown;
  onRetry: () => void;
}

export function CurrencyCatalogPanel({
  allCurrencies,
  hasLoaded,
  isLoading,
  isError,
  error,
  onRetry,
}: CurrencyCatalogPanelProps) {
  const pushToast = useUiStore((state) => state.pushToast);
  const [catalogSearch, setCatalogSearch] = useState("");
  const [catalogMode, setCatalogMode] = useState<CatalogFilterMode>("all");
  const [pendingToggleCode, setPendingToggleCode] = useState<string | null>(null);

  const toggleCurrencyMutation = useMutation({
    mutationFn: async (payload: { code: string; active: boolean }) =>
      expectOk(await commands.setCurrencyActive(payload.code, payload.active)),
    onMutate: ({ code }) => {
      setPendingToggleCode(code);
    },
    onSettled: () => {
      setPendingToggleCode(null);
    },
    onSuccess: async (updated) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: CURRENCIES_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: FX_QUERY_KEY }),
      ]);
      pushToast({
        tone: "positive",
        title: updated.isActive ? `${updated.code} activated` : `${updated.code} deactivated`,
        description: `${updated.name} is now ${updated.isActive ? "available in entry selectors" : "hidden from active selectors"}.`,
      });
    },
    onError: (err) => {
      pushToast({
        tone: "negative",
        title: "Failed to update currency state",
        description: err instanceof Error ? err.message : "Update failed.",
      });
    },
  });

  const filteredCatalog = useMemo(() => {
    const query = catalogSearch.trim().toLowerCase();
    return allCurrencies.filter((item) => {
      if (catalogMode === "active" && !item.isActive) {
        return false;
      }
      if (catalogMode === "custom" && !item.isCustom) {
        return false;
      }
      if (!query) {
        return true;
      }
      return (
        item.code.toLowerCase().includes(query) ||
        item.name.toLowerCase().includes(query) ||
        item.symbol.toLowerCase().includes(query)
      );
    });
  }, [allCurrencies, catalogMode, catalogSearch]);

  return (
    <Panel>
      <PanelHeader
        title={
          <span className="inline-flex items-center gap-2">
            <Coins aria-hidden="true" className="h-4 w-4 text-accent" />
            <span>Vault Currency Catalog</span>
          </span>
        }
        description={
          hasLoaded
            ? `${allCurrencies.filter((c) => c.isActive).length} active of ${allCurrencies.length} registered currencies`
            : "Loading vault currency registry..."
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <SegmentedControl
              ariaLabel="Currency catalog filter"
              size="xs"
              value={catalogMode}
              onValueChange={setCatalogMode}
              options={[
                { value: "all", label: "All" },
                { value: "active", label: "Active" },
                { value: "custom", label: "Custom" },
              ]}
            />

            <div className="w-60">
              <Input
                inputSize="sm"
                value={catalogSearch}
                onChange={(event) => setCatalogSearch(event.target.value)}
                placeholder="Filter code, name, or symbol..."
                leadingSlot={<Search className="h-3.5 w-3.5" />}
              />
            </div>
          </div>
        }
      />
      <PanelBody compact>
        {isError ? (
          <AlertBanner tone="negative" onRetry={onRetry} className="px-3 py-2">
            {error instanceof Error ? error.message : "Failed to load currency catalog."}
          </AlertBanner>
        ) : isLoading && filteredCatalog.length === 0 ? (
          <LoadingState label="Loading currency catalog..." />
        ) : (
          <div className="max-h-[480px] overflow-y-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead className="sticky top-0 z-[var(--z-sticky)] bg-elevated">
                <tr className="border-b border-hairline font-mono text-caption uppercase tracking-wider text-ink-muted">
                  <th className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] font-medium">
                    Code
                  </th>
                  <th className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] font-medium">
                    Name
                  </th>
                  <th className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] font-medium">
                    Symbol
                  </th>
                  <th className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] font-medium">
                    Minor Units
                  </th>
                  <th className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] font-medium">
                    Origin
                  </th>
                  <th className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right font-medium">
                    Postings
                  </th>
                  <th className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] font-medium">
                    Status
                  </th>
                  <th className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right font-medium">
                    Action
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-hairline">
                {filteredCatalog.map((item) => {
                  const cannotDisable = item.isActive && (item.isBase || item.postingCount > 0);
                  const disableReason = item.isBase
                    ? "Base reporting currency cannot be deactivated"
                    : item.postingCount > 0
                      ? "Referenced by existing ledger postings"
                      : undefined;

                  return (
                    <tr
                      key={item.code}
                      className="transition-colors duration-micro hover:bg-hover/50"
                    >
                      <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] font-mono font-medium text-ink">
                        <span className="inline-flex items-center gap-1.5">
                          {item.code}
                          {item.isBase && (
                            <Badge tone="accent" mono size="xs">
                              BASE
                            </Badge>
                          )}
                        </span>
                      </td>
                      <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-ink-secondary">
                        {item.name}
                      </td>
                      <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] font-mono text-ink-muted">
                        {item.symbol}
                      </td>
                      <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] font-mono text-ink-muted tabular-nums">
                        10^{item.exponent}
                      </td>
                      <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)]">
                        {item.isCustom ? (
                          <Badge tone="info" size="xs">
                            Custom
                          </Badge>
                        ) : (
                          <Badge tone="neutral" size="xs">
                            ISO-4217
                          </Badge>
                        )}
                      </td>
                      <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right font-mono text-ink-muted tabular-nums">
                        {item.postingCount}
                      </td>
                      <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)]">
                        <Badge tone={item.isActive ? "positive" : "neutral"} size="xs">
                          {item.isActive ? "Active" : "Inactive"}
                        </Badge>
                      </td>
                      <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right">
                        {cannotDisable && disableReason ? (
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <span className="inline-flex">
                                <Button
                                  type="button"
                                  size="xs"
                                  variant={item.isActive ? "ghost" : "secondary"}
                                  disabled
                                  loading={pendingToggleCode === item.code}
                                  aria-label={
                                    item.isActive
                                      ? `Deactivate ${item.code}`
                                      : `Activate ${item.code}`
                                  }
                                >
                                  {item.isActive ? "Deactivate" : "Activate"}
                                </Button>
                              </span>
                            </TooltipTrigger>
                            <TooltipContent>{disableReason}</TooltipContent>
                          </Tooltip>
                        ) : (
                          <Button
                            type="button"
                            size="xs"
                            variant={item.isActive ? "ghost" : "secondary"}
                            loading={pendingToggleCode === item.code}
                            aria-label={
                              item.isActive ? `Deactivate ${item.code}` : `Activate ${item.code}`
                            }
                            onClick={() =>
                              toggleCurrencyMutation.mutate({
                                code: item.code,
                                active: !item.isActive,
                              })
                            }
                          >
                            {item.isActive ? "Deactivate" : "Activate"}
                          </Button>
                        )}
                      </td>
                    </tr>
                  );
                })}
                {filteredCatalog.length === 0 && !isLoading && (
                  <tr>
                    <td colSpan={8} className="px-3 py-6 text-center text-xs text-ink-muted">
                      {catalogSearch.trim().length > 0
                        ? `No currencies match "${catalogSearch.trim()}".`
                        : catalogMode === "custom"
                          ? "No custom currencies registered yet."
                          : "No currencies match the current filter."}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </PanelBody>
    </Panel>
  );
}
