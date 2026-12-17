import { useMutation, useQuery } from "@tanstack/react-query";
import { ArrowRightLeft, Coins, Plus, Search, Trash2, X } from "lucide-react";
import { useMemo, useState } from "react";
import { PageBody, PageFrame, PageHeader, PageToolbar } from "@/components/shell";
import {
  Badge,
  Button,
  FinncaChart,
  type FinncaChartOption,
  Input,
  Panel,
  PanelBody,
  PanelHeader,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@/components/ui";
import {
  commands,
  type FxRateFilter_Serialize,
  type FxRateRecord,
  type FxRateType,
  type VaultCurrencyItem,
} from "@/lib/bindings";
import {
  buildChartTooltipStyle,
  escapeChartHtml,
  getFinncaChartTheme,
  withAlpha,
} from "@/lib/chartTheme";
import { cn } from "@/lib/cn";
import {
  CURRENCIES_QUERY_KEY,
  currenciesCatalogQueryKey,
  fetchCurrenciesFromIpc,
} from "@/lib/currencies";
import { formatFinncaError, formatMinorMoney } from "@/lib/format";
import { queryClient } from "@/lib/queryClient";
import { useSessionStore } from "@/stores/sessionStore";
import { useUiStore } from "@/stores/uiStore";
import { AddCustomCurrencyModal } from "./AddCustomCurrencyModal";
import { MissingFxBanner } from "./MissingFxBanner";
import {
  allCurrenciesQueryKey,
  FX_QUERY_KEY,
  fxExposureQueryKey,
  fxRatesQueryKey,
} from "./queryKeys";
import { RecordFxRateModal } from "./RecordFxRateModal";

export interface CurrenciesPageProps {
  baseCurrency?: string;
}

type CurrenciesTab = "fx" | "catalog";
type CatalogFilterMode = "all" | "active" | "custom";

const ALL_PAIR_SENTINEL = "__ALL__";

const RATE_TYPE_BADGE_TONE: Record<FxRateType, "accent" | "info" | "warning" | "neutral"> = {
  Spot: "info",
  Closing: "accent",
  Average: "warning",
  Executed: "neutral",
};

function selectTrendPair(
  rates: readonly FxRateRecord[],
  fromFilter: string,
  toFilter: string,
  baseCurrency: string,
): { from: string; to: string; points: FxRateRecord[] } | null {
  if (rates.length === 0) {
    return null;
  }

  let targetFrom = fromFilter !== ALL_PAIR_SENTINEL ? fromFilter : "";
  let targetTo = toFilter !== ALL_PAIR_SENTINEL ? toFilter : "";

  if (!targetFrom && !targetTo) {
    const first = rates[0];
    if (!first) {
      return null;
    }
    targetFrom = first.fromCurrency;
    targetTo = first.toCurrency;
  } else if (targetFrom && !targetTo) {
    const matchToBase = rates.find(
      (item) => item.fromCurrency === targetFrom && item.toCurrency === baseCurrency,
    );
    const fallback = rates.find((item) => item.fromCurrency === targetFrom);
    targetTo = (matchToBase ?? fallback)?.toCurrency ?? "";
  } else if (!targetFrom && targetTo) {
    const fallback = rates.find((item) => item.toCurrency === targetTo);
    targetFrom = fallback?.fromCurrency ?? "";
  }

  if (!targetFrom || !targetTo) {
    return null;
  }

  const matching = rates
    .filter((item) => item.fromCurrency === targetFrom && item.toCurrency === targetTo)
    .slice()
    .sort((a, b) => a.observedAt.localeCompare(b.observedAt) || a.id.localeCompare(b.id));

  return { from: targetFrom, to: targetTo, points: matching };
}

/**
 * Multi-Currency & FX Desk providing historical exchange rate tracking, Selinger
 * FX exposure reporting, and full ISO-4217 + custom currency catalog management.
 */
export function CurrenciesPage({ baseCurrency: propBaseCurrency }: CurrenciesPageProps) {
  const session = useSessionStore((state) => state.session);
  const privacyMode = useUiStore((state) => state.privacyMode);
  const pushToast = useUiStore((state) => state.pushToast);

  const vaultId = session?.vaultId;
  const resolvedBaseCurrency = propBaseCurrency ?? session?.baseCurrency ?? "";

  const [activeTab, setActiveTab] = useState<CurrenciesTab>("fx");
  const [fromFilter, setFromFilter] = useState<string>(ALL_PAIR_SENTINEL);
  const [toFilter, setToFilter] = useState<string>(ALL_PAIR_SENTINEL);
  const [catalogSearch, setCatalogSearch] = useState("");
  const [catalogMode, setCatalogMode] = useState<CatalogFilterMode>("all");

  const [recordModalOpen, setRecordModalOpen] = useState(false);
  const [recordPresetPair, setRecordPresetPair] = useState<{
    from?: string;
    to?: string;
  }>({});
  const [customModalOpen, setCustomModalOpen] = useState(false);
  const [pendingToggleCode, setPendingToggleCode] = useState<string | null>(null);
  const [pendingDeleteRateId, setPendingDeleteRateId] = useState<string | null>(null);

  const fxFilter: FxRateFilter_Serialize = useMemo(
    () => ({
      fromCurrency: fromFilter === ALL_PAIR_SENTINEL ? null : fromFilter,
      toCurrency: toFilter === ALL_PAIR_SENTINEL ? null : toFilter,
      limit: 200,
    }),
    [fromFilter, toFilter],
  );

  const activeCurrenciesQuery = useQuery({
    queryKey: currenciesCatalogQueryKey(vaultId),
    queryFn: fetchCurrenciesFromIpc,
  });

  const allCurrenciesQuery = useQuery({
    queryKey: allCurrenciesQueryKey(vaultId),
    queryFn: async () => {
      const result = await commands.listAllCurrencies();
      if (result.status === "error") {
        throw new Error(formatFinncaError(result.error));
      }
      return result.data;
    },
  });

  const fxRatesQuery = useQuery({
    queryKey: fxRatesQueryKey(vaultId, fxFilter),
    queryFn: async () => {
      const result = await commands.listFxRates(fxFilter);
      if (result.status === "error") {
        throw new Error(formatFinncaError(result.error));
      }
      return result.data;
    },
  });

  const fxExposureQuery = useQuery({
    queryKey: fxExposureQueryKey(vaultId),
    queryFn: async () => {
      const result = await commands.getFxExposure();
      if (result.status === "error") {
        throw new Error(formatFinncaError(result.error));
      }
      return result.data;
    },
  });

  const deleteFxMutation = useMutation({
    mutationFn: async (rateId: string) => {
      const result = await commands.deleteFxRate(rateId);
      if (result.status === "error") {
        throw new Error(formatFinncaError(result.error));
      }
    },
    onMutate: (rateId) => {
      setPendingDeleteRateId(rateId);
    },
    onSettled: () => {
      setPendingDeleteRateId(null);
    },
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: FX_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: ["reports"] }),
      ]);
      pushToast({
        tone: "positive",
        title: "FX rate removed",
        description: "The manual FX rate snapshot was deleted.",
      });
    },
    onError: (error) => {
      pushToast({
        tone: "negative",
        title: "Could not delete FX rate",
        description: error instanceof Error ? error.message : "Delete failed.",
      });
    },
  });

  const toggleCurrencyMutation = useMutation({
    mutationFn: async (payload: { code: string; active: boolean }) => {
      const result = await commands.setCurrencyActive(payload.code, payload.active);
      if (result.status === "error") {
        throw new Error(formatFinncaError(result.error));
      }
      return result.data;
    },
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
    onError: (error) => {
      pushToast({
        tone: "negative",
        title: "Failed to update currency state",
        description: error instanceof Error ? error.message : "Update failed.",
      });
    },
  });

  const activeCurrencies = activeCurrenciesQuery.data ?? [];
  const allCurrencies = allCurrenciesQuery.data ?? [];
  const fxRates = fxRatesQuery.data ?? [];
  const exposure = fxExposureQuery.data;
  const effectiveBaseCurrency = exposure?.baseCurrency ?? resolvedBaseCurrency;

  const trendSeries = useMemo(
    () => selectTrendPair(fxRates, fromFilter, toFilter, effectiveBaseCurrency),
    [fxRates, fromFilter, toFilter, effectiveBaseCurrency],
  );

  const fxTrendOption = useMemo<FinncaChartOption>(() => {
    const theme = getFinncaChartTheme();
    const points = trendSeries?.points ?? [];
    const dates = points.map((item) => item.observedAt);
    const values = points.map((item) => {
      const parsed = Number(item.rateDecimal);
      return Number.isFinite(parsed) ? parsed : 0;
    });

    return {
      animationDuration: 220,
      grid: { top: 18, right: 16, bottom: 26, left: 64, containLabel: true },
      tooltip: {
        ...buildChartTooltipStyle(theme),
        trigger: "axis",
        axisPointer: {
          type: "line",
          lineStyle: { color: theme.hairlineStrong, type: "dashed" },
        },
        formatter: (params: unknown) => {
          const arr = Array.isArray(params) ? params : [params];
          const first = arr[0] as { dataIndex?: number } | undefined;
          const idx = typeof first?.dataIndex === "number" ? first.dataIndex : -1;
          const point = idx >= 0 ? points[idx] : undefined;
          if (!point) {
            return "";
          }
          return [
            `<div style="font-size:10px;color:${theme.inkMuted};margin-bottom:3px;">${escapeChartHtml(point.observedAt)} · ${escapeChartHtml(point.rateType)}</div>`,
            `<div style="font-weight:600;color:${theme.accent};">1 ${escapeChartHtml(point.fromCurrency)} = ${escapeChartHtml(point.rateDecimal)} ${escapeChartHtml(point.toCurrency)}</div>`,
            `<div style="font-size:10px;color:${theme.inkSecondary};margin-top:2px;">Source: ${escapeChartHtml(point.source)}</div>`,
          ].join("");
        },
      },
      xAxis: {
        type: "category",
        data: dates,
        boundaryGap: false,
        axisLine: { lineStyle: { color: theme.hairline } },
        axisTick: { show: false },
        axisLabel: { color: theme.inkMuted, fontFamily: theme.fontMono, fontSize: 10 },
      },
      yAxis: {
        type: "value",
        scale: true,
        splitLine: { lineStyle: { color: theme.hairline } },
        axisLabel: { color: theme.inkMuted, fontFamily: theme.fontMono, fontSize: 10 },
      },
      series: [
        {
          name: trendSeries ? `${trendSeries.from}/${trendSeries.to}` : "Rate",
          type: "line",
          smooth: false,
          symbol: "circle",
          symbolSize: 6,
          data: values,
          lineStyle: { color: theme.accent, width: 2 },
          itemStyle: { color: theme.accent, borderColor: theme.surface, borderWidth: 1.5 },
          areaStyle: {
            color: {
              type: "linear",
              x: 0,
              y: 0,
              x2: 0,
              y2: 1,
              colorStops: [
                { offset: 0, color: withAlpha(theme.accent, 0.2) },
                { offset: 1, color: withAlpha(theme.accent, 0.01) },
              ],
            },
          },
        },
      ],
    };
  }, [trendSeries]);

  const filteredCatalog = useMemo(() => {
    const query = catalogSearch.trim().toLowerCase();
    return allCurrencies.filter((item: VaultCurrencyItem) => {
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

  const openRecordModalForPair = (from?: string, to?: string) => {
    setRecordPresetPair({ from, to });
    setRecordModalOpen(true);
  };

  const hasPairFilter = fromFilter !== ALL_PAIR_SENTINEL || toFilter !== ALL_PAIR_SENTINEL;

  return (
    <PageFrame>
      <PageHeader>
        <div>
          <p className="font-mono text-[10px] uppercase tracking-[0.08em] text-ink-muted">
            {"WORKBENCH // CURRENCIES"}
          </p>
          <h1 className="mt-1 text-base font-semibold tracking-tight text-ink">
            Currencies & FX Desk
          </h1>
          <p className="mt-0.5 text-xs text-ink-muted">
            Multi-currency FX rate snapshots, Selinger trading positions, and vault precision
            catalog.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Badge tone="accent" mono>
            BASE: {effectiveBaseCurrency}
          </Badge>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            leftIcon={<Plus className="h-3.5 w-3.5" />}
            onClick={() => setCustomModalOpen(true)}
          >
            Add Custom Currency
          </Button>
          <Button
            type="button"
            variant="primary"
            size="sm"
            leftIcon={<ArrowRightLeft className="h-3.5 w-3.5" />}
            onClick={() => openRecordModalForPair()}
          >
            Record FX Rate
          </Button>
        </div>
      </PageHeader>

      <Tabs
        value={activeTab}
        onValueChange={(value) => setActiveTab(value as CurrenciesTab)}
        className="flex min-h-0 flex-1 flex-col overflow-hidden"
      >
        <PageToolbar>
          <TabsList variant="segmented">
            <TabsTrigger value="fx">FX Rates & Exposure</TabsTrigger>
            <TabsTrigger value="catalog">
              Currency Catalog
              {allCurrencies.length > 0 && (
                <span className="ml-1 font-mono text-[10px] text-ink-muted tabular-nums">
                  ({allCurrencies.filter((c) => c.isActive).length})
                </span>
              )}
            </TabsTrigger>
          </TabsList>
        </PageToolbar>

        <PageBody scroll="panel">
          <TabsContent value="fx" className="mt-0 space-y-4">
            <MissingFxBanner currencies={exposure?.missingFxCurrencies ?? []} />

            <Panel>
              <PanelHeader
                title={
                  <span className="inline-flex items-center gap-2">
                    <span>FX Rate Trajectory</span>
                    {trendSeries && (
                      <Badge tone="accent" mono size="xs">
                        {trendSeries.from} → {trendSeries.to}
                      </Badge>
                    )}
                  </span>
                }
                description={
                  trendSeries
                    ? `${trendSeries.points.length} observation${trendSeries.points.length === 1 ? "" : "s"} plotted chronologically`
                    : "Record an FX rate snapshot to visualize historical rate movements"
                }
                actions={
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="w-32">
                      <Select value={fromFilter} onValueChange={setFromFilter}>
                        <SelectTrigger
                          aria-label="Filter source currency"
                          className="h-7 text-xs font-mono"
                        >
                          <SelectValue placeholder="From" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value={ALL_PAIR_SENTINEL}>From: All</SelectItem>
                          {activeCurrencies.map((currency) => (
                            <SelectItem key={currency.code} value={currency.code}>
                              <span className="font-mono">{currency.code}</span>
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>

                    <div className="w-32">
                      <Select value={toFilter} onValueChange={setToFilter}>
                        <SelectTrigger
                          aria-label="Filter target currency"
                          className="h-7 text-xs font-mono"
                        >
                          <SelectValue placeholder="To" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value={ALL_PAIR_SENTINEL}>To: All</SelectItem>
                          {activeCurrencies.map((currency) => (
                            <SelectItem key={currency.code} value={currency.code}>
                              <span className="font-mono">{currency.code}</span>
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>

                    {hasPairFilter && (
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        leftIcon={<X className="h-3 w-3" />}
                        onClick={() => {
                          setFromFilter(ALL_PAIR_SENTINEL);
                          setToFilter(ALL_PAIR_SENTINEL);
                        }}
                      >
                        Clear
                      </Button>
                    )}
                  </div>
                }
              />
              <PanelBody>
                <FinncaChart
                  option={fxTrendOption}
                  ariaLabel={
                    trendSeries
                      ? `FX rate trend chart for ${trendSeries.from} to ${trendSeries.to}`
                      : "FX rate trend chart"
                  }
                  height={230}
                  loading={fxRatesQuery.isLoading}
                  empty={
                    !fxRatesQuery.isLoading && (!trendSeries || trendSeries.points.length === 0)
                  }
                  emptyMessage="No FX rate observations match the selected currency pair."
                  testId="fx-trend-chart"
                />
              </PanelBody>
            </Panel>

            <Panel>
              <PanelHeader
                title="Multi-Currency FX Exposure Summary"
                description="Net assets, liabilities, and Selinger Trading:FX clearing positions across active ledger currencies."
              />
              <PanelBody compact>
                {fxExposureQuery.isError ? (
                  <div
                    role="alert"
                    className="flex items-center justify-between gap-3 rounded-xs border border-negative-border bg-negative-subtle px-3 py-2 text-xs text-negative"
                  >
                    <span>
                      {fxExposureQuery.error instanceof Error
                        ? fxExposureQuery.error.message
                        : "Failed to load FX exposure summary."}
                    </span>
                    <Button
                      size="xs"
                      variant="secondary"
                      onClick={() => void fxExposureQuery.refetch()}
                    >
                      Retry
                    </Button>
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full border-collapse text-left text-xs">
                      <thead>
                        <tr className="border-b border-hairline font-mono text-[10px] uppercase tracking-wider text-ink-muted">
                          <th className="px-3 py-2 font-medium">Currency</th>
                          <th className="px-3 py-2 text-right font-medium">Assets</th>
                          <th className="px-3 py-2 text-right font-medium">Liabilities</th>
                          <th className="px-3 py-2 text-right font-medium">Net Native</th>
                          <th className="px-3 py-2 text-right font-medium">Trading:FX Position</th>
                          <th className="px-3 py-2 text-right font-medium">Latest Rate</th>
                          <th className="px-3 py-2 text-right font-medium">Base Equivalent</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-hairline">
                        {(exposure?.items ?? []).map((item) => {
                          const isBase = item.currencyCode === effectiveBaseCurrency;
                          return (
                            <tr key={item.currencyCode} className="hover:bg-hover/50">
                              <td className="px-3 py-2">
                                <div className="flex items-center gap-1.5">
                                  <span className="font-mono font-medium text-ink">
                                    {item.currencyCode}
                                  </span>
                                  {isBase && (
                                    <Badge tone="accent" mono size="xs">
                                      BASE
                                    </Badge>
                                  )}
                                </div>
                              </td>
                              <td className="px-3 py-2 text-right font-mono text-ink-secondary tabular-nums">
                                {formatMinorMoney(item.assetsMinor, item.exponent, item.symbol, {
                                  privacyBlur: privacyMode,
                                })}
                              </td>
                              <td className="px-3 py-2 text-right font-mono text-ink-secondary tabular-nums">
                                {formatMinorMoney(
                                  item.liabilitiesMinor,
                                  item.exponent,
                                  item.symbol,
                                  {
                                    privacyBlur: privacyMode,
                                  },
                                )}
                              </td>
                              <td
                                className={cn(
                                  "px-3 py-2 text-right font-mono font-medium tabular-nums",
                                  privacyMode
                                    ? "text-ink-muted"
                                    : item.netNativeMinor >= 0
                                      ? "text-positive"
                                      : "text-negative",
                                )}
                              >
                                {formatMinorMoney(item.netNativeMinor, item.exponent, item.symbol, {
                                  showSign: true,
                                  privacyBlur: privacyMode,
                                })}
                              </td>
                              <td className="px-3 py-2 text-right font-mono text-ink-muted tabular-nums">
                                {formatMinorMoney(
                                  item.tradingPositionMinor,
                                  item.exponent,
                                  item.symbol,
                                  { showSign: true, privacyBlur: privacyMode },
                                )}
                              </td>
                              <td className="px-3 py-2 text-right font-mono tabular-nums">
                                {isBase ? (
                                  <span className="text-ink-muted">1.0 (BASE)</span>
                                ) : item.latestRateDecimal ? (
                                  <span className="text-ink-secondary">
                                    1 {item.currencyCode} = {item.latestRateDecimal}{" "}
                                    {effectiveBaseCurrency}
                                  </span>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      openRecordModalForPair(
                                        item.currencyCode,
                                        effectiveBaseCurrency,
                                      )
                                    }
                                    className="inline-flex items-center gap-1 rounded-xs border border-warning-border bg-warning-subtle px-1.5 py-0.5 text-[10px] font-medium text-warning hover:bg-hover cursor-pointer"
                                  >
                                    Missing Rate · Set
                                  </button>
                                )}
                              </td>
                              <td className="px-3 py-2 text-right font-mono font-medium text-ink tabular-nums">
                                {item.baseEquivalentMinor !== null && exposure
                                  ? formatMinorMoney(
                                      item.baseEquivalentMinor,
                                      exposure.baseExponent,
                                      exposure.baseSymbol,
                                      { showSign: true, privacyBlur: privacyMode },
                                    )
                                  : "—"}
                              </td>
                            </tr>
                          );
                        })}
                        {(exposure?.items ?? []).length === 0 && !fxExposureQuery.isLoading && (
                          <tr>
                            <td
                              colSpan={7}
                              className="px-3 py-6 text-center text-xs text-ink-muted"
                            >
                              No posted multi-currency positions recorded yet.
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                )}
              </PanelBody>
            </Panel>

            <Panel>
              <PanelHeader
                title="FX Rate Snapshot Ledger"
                description="Recorded manual quotes and transaction-executed FX rates (Draft entries excluded)."
              />
              <PanelBody compact>
                {fxRatesQuery.isError ? (
                  <div
                    role="alert"
                    className="flex items-center justify-between gap-3 rounded-xs border border-negative-border bg-negative-subtle px-3 py-2 text-xs text-negative"
                  >
                    <span>
                      {fxRatesQuery.error instanceof Error
                        ? fxRatesQuery.error.message
                        : "Failed to load FX rate snapshots."}
                    </span>
                    <Button
                      size="xs"
                      variant="secondary"
                      onClick={() => void fxRatesQuery.refetch()}
                    >
                      Retry
                    </Button>
                  </div>
                ) : (
                  <div className="max-h-[340px] overflow-y-auto">
                    <table className="w-full border-collapse text-left text-xs">
                      <thead>
                        <tr className="border-b border-hairline font-mono text-[10px] uppercase tracking-wider text-ink-muted">
                          <th className="px-3 py-2 font-medium">Observed Date</th>
                          <th className="px-3 py-2 font-medium">Pair</th>
                          <th className="px-3 py-2 text-right font-medium">Rate</th>
                          <th className="px-3 py-2 font-medium">Type</th>
                          <th className="px-3 py-2 font-medium">Source</th>
                          <th className="px-3 py-2 text-right font-medium">Action</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-hairline">
                        {fxRates.map((rate) => (
                          <tr key={rate.id} className="hover:bg-hover/50">
                            <td className="px-3 py-2 font-mono text-ink-secondary tabular-nums">
                              {rate.observedAt}
                            </td>
                            <td className="px-3 py-2 font-mono font-medium text-ink">
                              {rate.fromCurrency} → {rate.toCurrency}
                            </td>
                            <td className="px-3 py-2 text-right font-mono text-ink tabular-nums">
                              {rate.rateDecimal}
                            </td>
                            <td className="px-3 py-2">
                              <Badge tone={RATE_TYPE_BADGE_TONE[rate.rateType]} size="xs">
                                {rate.rateType}
                              </Badge>
                            </td>
                            <td className="px-3 py-2 font-mono text-[11px] text-ink-muted">
                              {rate.source}
                            </td>
                            <td className="px-3 py-2 text-right">
                              {rate.canDelete ? (
                                <Button
                                  type="button"
                                  size="xs"
                                  variant="ghost"
                                  aria-label={`Delete FX rate ${rate.fromCurrency} to ${rate.toCurrency} on ${rate.observedAt}`}
                                  loading={pendingDeleteRateId === rate.id}
                                  onClick={() => deleteFxMutation.mutate(rate.id)}
                                  className="text-ink-muted hover:text-negative"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </Button>
                              ) : (
                                <span
                                  title="Transaction-linked rates cannot be deleted"
                                  className="font-mono text-[10px] text-ink-subtle"
                                >
                                  Locked
                                </span>
                              )}
                            </td>
                          </tr>
                        ))}
                        {fxRates.length === 0 && !fxRatesQuery.isLoading && (
                          <tr>
                            <td
                              colSpan={6}
                              className="px-3 py-6 text-center text-xs text-ink-muted"
                            >
                              No FX rates recorded yet. Click "Record FX Rate" to add a snapshot.
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                )}
              </PanelBody>
            </Panel>
          </TabsContent>

          <TabsContent value="catalog" className="mt-0 space-y-4">
            <Panel>
              <PanelHeader
                title={
                  <span className="inline-flex items-center gap-2">
                    <Coins aria-hidden="true" className="h-4 w-4 text-accent" />
                    <span>Vault Currency Catalog</span>
                  </span>
                }
                description={
                  allCurrenciesQuery.data
                    ? `${allCurrencies.filter((c) => c.isActive).length} active of ${allCurrencies.length} registered currencies`
                    : "Loading vault currency registry..."
                }
                actions={
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="inline-flex items-center rounded-xs border border-hairline bg-canvas p-0.5">
                      {(["all", "active", "custom"] as const).map((mode) => (
                        <button
                          key={mode}
                          type="button"
                          onClick={() => setCatalogMode(mode)}
                          className={cn(
                            "rounded-xs px-2 py-0.5 text-[11px] font-medium capitalize transition-colors cursor-pointer",
                            catalogMode === mode
                              ? "bg-elevated text-ink shadow-[inset_0_0_0_1px_var(--color-hairline-strong)]"
                              : "text-ink-muted hover:text-ink",
                          )}
                        >
                          {mode}
                        </button>
                      ))}
                    </div>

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
                {allCurrenciesQuery.isError ? (
                  <div
                    role="alert"
                    className="flex items-center justify-between gap-3 rounded-xs border border-negative-border bg-negative-subtle px-3 py-2 text-xs text-negative"
                  >
                    <span>
                      {allCurrenciesQuery.error instanceof Error
                        ? allCurrenciesQuery.error.message
                        : "Failed to load currency catalog."}
                    </span>
                    <Button
                      size="xs"
                      variant="secondary"
                      onClick={() => void allCurrenciesQuery.refetch()}
                    >
                      Retry
                    </Button>
                  </div>
                ) : (
                  <div className="max-h-[480px] overflow-y-auto">
                    <table className="w-full border-collapse text-left text-xs">
                      <thead>
                        <tr className="border-b border-hairline font-mono text-[10px] uppercase tracking-wider text-ink-muted">
                          <th className="px-3 py-2 font-medium">Code</th>
                          <th className="px-3 py-2 font-medium">Name</th>
                          <th className="px-3 py-2 font-medium">Symbol</th>
                          <th className="px-3 py-2 font-medium">Minor Units</th>
                          <th className="px-3 py-2 font-medium">Origin</th>
                          <th className="px-3 py-2 text-right font-medium">Postings</th>
                          <th className="px-3 py-2 font-medium">Status</th>
                          <th className="px-3 py-2 text-right font-medium">Action</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-hairline">
                        {filteredCatalog.map((item) => {
                          const cannotDisable =
                            item.isActive && (item.isBase || item.postingCount > 0);
                          const disableReason = item.isBase
                            ? "Base reporting currency cannot be deactivated"
                            : item.postingCount > 0
                              ? "Referenced by existing ledger postings"
                              : undefined;

                          return (
                            <tr key={item.code} className="hover:bg-hover/50">
                              <td className="px-3 py-2 font-mono font-medium text-ink">
                                <span className="inline-flex items-center gap-1.5">
                                  {item.code}
                                  {item.isBase && (
                                    <Badge tone="accent" mono size="xs">
                                      BASE
                                    </Badge>
                                  )}
                                </span>
                              </td>
                              <td className="px-3 py-2 text-ink-secondary">{item.name}</td>
                              <td className="px-3 py-2 font-mono text-ink-muted">{item.symbol}</td>
                              <td className="px-3 py-2 font-mono text-ink-muted tabular-nums">
                                10^{item.exponent}
                              </td>
                              <td className="px-3 py-2">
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
                              <td className="px-3 py-2 text-right font-mono text-ink-muted tabular-nums">
                                {item.postingCount}
                              </td>
                              <td className="px-3 py-2">
                                <Badge tone={item.isActive ? "positive" : "neutral"} size="xs">
                                  {item.isActive ? "Active" : "Inactive"}
                                </Badge>
                              </td>
                              <td className="px-3 py-2 text-right">
                                <Button
                                  type="button"
                                  size="xs"
                                  variant={item.isActive ? "ghost" : "secondary"}
                                  disabled={cannotDisable}
                                  loading={pendingToggleCode === item.code}
                                  title={disableReason}
                                  aria-label={
                                    item.isActive
                                      ? `Deactivate ${item.code}`
                                      : `Activate ${item.code}`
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
                              </td>
                            </tr>
                          );
                        })}
                        {filteredCatalog.length === 0 && !allCurrenciesQuery.isLoading && (
                          <tr>
                            <td
                              colSpan={8}
                              className="px-3 py-6 text-center text-xs text-ink-muted"
                            >
                              No currencies match "{catalogSearch}".
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                )}
              </PanelBody>
            </Panel>
          </TabsContent>
        </PageBody>
      </Tabs>

      <RecordFxRateModal
        open={recordModalOpen}
        onOpenChange={setRecordModalOpen}
        currencies={activeCurrencies}
        baseCurrency={effectiveBaseCurrency}
        initialFromCurrency={recordPresetPair.from}
        initialToCurrency={recordPresetPair.to}
      />

      <AddCustomCurrencyModal open={customModalOpen} onOpenChange={setCustomModalOpen} />
    </PageFrame>
  );
}
