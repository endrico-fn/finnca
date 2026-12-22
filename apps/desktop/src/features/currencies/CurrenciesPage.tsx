import { useMutation, useQuery } from "@tanstack/react-query";
import { ArrowRightLeft, Plus } from "lucide-react";
import { useMemo, useState } from "react";
import { PageBody, PageFrame, PageHeader, PageToolbar } from "@/components/shell";
import {
  Badge,
  Button,
  ConfirmDialog,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@/components/ui";
import { commands, type FxRateFilter_Serialize, type FxRateRecord } from "@/lib/bindings";
import { currenciesCatalogQueryKey, fetchCurrenciesFromIpc } from "@/lib/currencies";
import { formatFinncaError } from "@/lib/format";
import { queryClient } from "@/lib/queryClient";
import { REPORTS_QUERY_KEY } from "@/lib/queryKeys";
import { useSessionStore } from "@/stores/sessionStore";
import { useUiStore } from "@/stores/uiStore";
import { AddCustomCurrencyModal } from "./AddCustomCurrencyModal";
import { CurrencyCatalogPanel } from "./CurrencyCatalogPanel";
import { FxExposurePanel } from "./FxExposurePanel";
import { FxRatesPanel } from "./FxRatesPanel";
import { ALL_PAIR_SENTINEL, FxTrajectoryPanel } from "./FxTrajectoryPanel";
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

export function CurrenciesPage({ baseCurrency: propBaseCurrency }: CurrenciesPageProps) {
  const session = useSessionStore((state) => state.session);
  const privacyMode = useUiStore((state) => state.privacyMode);
  const pushToast = useUiStore((state) => state.pushToast);

  const vaultId = session?.vaultId;
  const resolvedBaseCurrency = propBaseCurrency ?? session?.baseCurrency ?? "";

  const [activeTab, setActiveTab] = useState<CurrenciesTab>("fx");
  const [fromFilter, setFromFilter] = useState<string>(ALL_PAIR_SENTINEL);
  const [toFilter, setToFilter] = useState<string>(ALL_PAIR_SENTINEL);

  const [recordModalOpen, setRecordModalOpen] = useState(false);
  const [recordPresetPair, setRecordPresetPair] = useState<{
    from?: string;
    to?: string;
  }>({});
  const [customModalOpen, setCustomModalOpen] = useState(false);
  const [pendingDeleteRateId, setPendingDeleteRateId] = useState<string | null>(null);
  const [confirmDeleteRate, setConfirmDeleteRate] = useState<FxRateRecord | null>(null);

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
        queryClient.invalidateQueries({ queryKey: REPORTS_QUERY_KEY }),
      ]);
      setConfirmDeleteRate(null);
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

  const activeCurrencies = activeCurrenciesQuery.data ?? [];
  const allCurrencies = allCurrenciesQuery.data ?? [];
  const fxRates = fxRatesQuery.data ?? [];
  const exposure = fxExposureQuery.data;
  const effectiveBaseCurrency = exposure?.baseCurrency ?? resolvedBaseCurrency;

  const openRecordModalForPair = (from?: string, to?: string) => {
    setRecordPresetPair({ from, to });
    setRecordModalOpen(true);
  };

  return (
    <PageFrame>
      <PageHeader>
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-title font-semibold leading-tight tracking-tight text-ink">
              Currencies & FX Desk
            </h1>
            <Badge tone="accent" mono size="xs">
              {effectiveBaseCurrency}
            </Badge>
          </div>
          <p className="mt-0.5 text-label text-ink-muted">
            Multi-currency FX rate snapshots, Selinger trading positions, and vault precision
            catalog.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="secondary"
            size="xs"
            leftIcon={<Plus className="h-3.5 w-3.5" />}
            onClick={() => setCustomModalOpen(true)}
          >
            Add Custom Currency
          </Button>
          <Button
            type="button"
            variant="primary"
            size="xs"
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
          <TabsList variant="segmented" aria-label="Currencies sections" className="h-7 p-0.5">
            <TabsTrigger value="fx" className="h-6 px-2.5 text-label">
              FX Rates & Exposure
            </TabsTrigger>
            <TabsTrigger value="catalog" className="h-6 px-2.5 text-label">
              <span>Currency Catalog</span>
              {allCurrencies.length > 0 && (
                <Badge tone="neutral" mono size="xs">
                  {allCurrencies.filter((c) => c.isActive).length}
                </Badge>
              )}
            </TabsTrigger>
          </TabsList>
        </PageToolbar>

        <PageBody scroll="panel">
          <TabsContent value="fx" className="mt-0 space-y-[var(--space-section-gap)]">
            <MissingFxBanner currencies={exposure?.missingFxCurrencies ?? []} />

            <FxTrajectoryPanel
              fxRates={fxRates}
              activeCurrencies={activeCurrencies}
              fromFilter={fromFilter}
              toFilter={toFilter}
              effectiveBaseCurrency={effectiveBaseCurrency}
              isLoading={fxRatesQuery.isLoading}
              onFromFilterChange={setFromFilter}
              onToFilterChange={setToFilter}
              onClearPairFilter={() => {
                setFromFilter(ALL_PAIR_SENTINEL);
                setToFilter(ALL_PAIR_SENTINEL);
              }}
            />

            <FxExposurePanel
              exposure={exposure}
              effectiveBaseCurrency={effectiveBaseCurrency}
              privacyMode={privacyMode}
              isLoading={fxExposureQuery.isLoading}
              isError={fxExposureQuery.isError}
              error={fxExposureQuery.error}
              onRetry={() => void fxExposureQuery.refetch()}
              onOpenRecordModalForPair={openRecordModalForPair}
            />

            <FxRatesPanel
              fxRates={fxRates}
              pendingDeleteRateId={pendingDeleteRateId}
              isLoading={fxRatesQuery.isLoading}
              isError={fxRatesQuery.isError}
              error={fxRatesQuery.error}
              onRetry={() => void fxRatesQuery.refetch()}
              onDeleteRate={(rateId) => {
                const target = fxRates.find((r) => r.id === rateId) ?? null;
                setConfirmDeleteRate(target);
              }}
            />
          </TabsContent>

          <TabsContent value="catalog" className="mt-0 space-y-[var(--space-section-gap)]">
            <CurrencyCatalogPanel
              allCurrencies={allCurrencies}
              hasLoaded={Boolean(allCurrenciesQuery.data)}
              isLoading={allCurrenciesQuery.isLoading}
              isError={allCurrenciesQuery.isError}
              error={allCurrenciesQuery.error}
              onRetry={() => void allCurrenciesQuery.refetch()}
            />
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

      <ConfirmDialog
        open={Boolean(confirmDeleteRate)}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            setConfirmDeleteRate(null);
          }
        }}
        title="Delete FX Rate Snapshot"
        description={
          confirmDeleteRate
            ? `Delete manual quote ${confirmDeleteRate.fromCurrency} → ${confirmDeleteRate.toCurrency} (${confirmDeleteRate.rateDecimal}) observed on ${confirmDeleteRate.observedAt}?`
            : ""
        }
        loading={deleteFxMutation.isPending}
        onConfirm={() => {
          if (confirmDeleteRate) {
            deleteFxMutation.mutate(confirmDeleteRate.id);
          }
        }}
      />
    </PageFrame>
  );
}
