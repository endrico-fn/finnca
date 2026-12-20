import { useQuery } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useMemo, useState } from "react";
import { PageBody, PageFrame, PageHeader, PageToolbar } from "@/components/shell";
import {
  Badge,
  Button,
  SegmentedControl,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@/components/ui";
import { accountListQueryKey } from "@/features/accounts/queryKeys";
import { tagsQueryKey } from "@/features/ledger/queryKeys";
import {
  type BudgetProgressItem,
  type CurrencyDef,
  commands,
  type ScheduledEntryItem,
} from "@/lib/bindings";
import { cn } from "@/lib/cn";
import { currenciesCatalogQueryKey, fetchCurrenciesFromIpc } from "@/lib/currencies";
import { formatFinncaError } from "@/lib/format";
import { useSessionStore } from "@/stores/sessionStore";
import { useUiStore } from "@/stores/uiStore";
import { BudgetModal } from "./BudgetModal";
import { BudgetsTabPanel } from "./BudgetsTabPanel";
import { formatScheduledDisplayAmount } from "./planningUtils";
import { budgetsQueryKey, scheduledQueryKey } from "./queryKeys";
import { ScheduledModal } from "./ScheduledModal";
import {
  SCHEDULED_VIEW_MODE_OPTIONS,
  ScheduledTabPanel,
  type ScheduledViewMode,
} from "./ScheduledTabPanel";

export { formatScheduledDisplayAmount };

export interface PlanningPageProps {
  baseCurrency?: string;
}

type PlanningTab = "budgets" | "scheduled";

export function PlanningPage({ baseCurrency: propBaseCurrency }: PlanningPageProps) {
  const session = useSessionStore((state) => state.session);
  const privacyMode = useUiStore((state) => state.privacyMode);

  const vaultId = session?.vaultId;
  const resolvedBaseCurrency = propBaseCurrency ?? session?.baseCurrency ?? "USD";

  const [activeTab, setActiveTab] = useState<PlanningTab>("budgets");
  const [scheduledViewMode, setScheduledViewMode] = useState<ScheduledViewMode>("list");
  const [budgetAsOfDate, setBudgetAsOfDate] = useState<string | null>(null);
  const [budgetModalOpen, setBudgetModalOpen] = useState(false);
  const [editingBudget, setEditingBudget] = useState<BudgetProgressItem | null>(null);
  const [scheduledModalOpen, setScheduledModalOpen] = useState(false);
  const [editingScheduled, setEditingScheduled] = useState<ScheduledEntryItem | null>(null);
  const [initialScheduledDueDate, setInitialScheduledDueDate] = useState<string | null>(null);

  const budgetsQuery = useQuery({
    queryKey: budgetsQueryKey(vaultId, budgetAsOfDate),
    queryFn: async () => {
      const result = await commands.listBudgets(budgetAsOfDate);
      if (result.status === "error") {
        throw new Error(formatFinncaError(result.error));
      }
      return result.data;
    },
  });

  const scheduledQuery = useQuery({
    queryKey: scheduledQueryKey(vaultId, null),
    queryFn: async () => {
      const result = await commands.listScheduled(null);
      if (result.status === "error") {
        throw new Error(formatFinncaError(result.error));
      }
      return result.data;
    },
  });

  const accountsQuery = useQuery({
    queryKey: accountListQueryKey(vaultId, false, false),
    queryFn: async () => {
      const result = await commands.listAccounts({
        accountType: null,
        search: null,
        includeArchived: false,
        includeSystem: false,
      });
      if (result.status === "error") {
        throw new Error(formatFinncaError(result.error));
      }
      return result.data;
    },
  });

  const currenciesQuery = useQuery({
    queryKey: currenciesCatalogQueryKey(vaultId),
    queryFn: fetchCurrenciesFromIpc,
  });

  const tagsQuery = useQuery({
    queryKey: tagsQueryKey(vaultId),
    queryFn: async () => {
      const result = await commands.listTags();
      if (result.status === "error") {
        throw new Error(formatFinncaError(result.error));
      }
      return result.data;
    },
  });

  const budgets = budgetsQuery.data ?? [];
  const scheduledEntries = scheduledQuery.data ?? [];
  const accounts = accountsQuery.data ?? [];
  const currencies = currenciesQuery.data ?? [];
  const tags = tagsQuery.data ?? [];

  const existingPaths = useMemo(() => accounts.map((account) => account.path), [accounts]);
  const currencyByCode = useMemo(() => {
    const map = new Map<string, CurrencyDef>();
    for (const currency of currencies) {
      map.set(currency.code, currency);
    }
    return map;
  }, [currencies]);

  const dueScheduledQueue = useMemo(
    () => scheduledEntries.filter((item) => item.isActive && (item.isOverdue || item.isDueToday)),
    [scheduledEntries],
  );

  return (
    <PageFrame>
      <PageHeader>
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-[15px] font-semibold leading-tight tracking-tight text-ink">
              Planning
            </h1>
            <Badge tone="accent" mono size="xs">
              {resolvedBaseCurrency}
            </Badge>
          </div>
          <p className="mt-0.5 text-[11px] text-ink-muted">
            Multi-currency prefix spending budgets with rollover carry and recurring journal
            schedules.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {activeTab === "budgets" ? (
            <Button
              type="button"
              variant="primary"
              size="xs"
              leftIcon={<Plus className="h-3.5 w-3.5" />}
              onClick={() => {
                setEditingBudget(null);
                setBudgetModalOpen(true);
              }}
            >
              New Budget
            </Button>
          ) : (
            <Button
              type="button"
              variant="primary"
              size="xs"
              leftIcon={<Plus className="h-3.5 w-3.5" />}
              onClick={() => {
                setEditingScheduled(null);
                setInitialScheduledDueDate(null);
                setScheduledModalOpen(true);
              }}
            >
              New Schedule
            </Button>
          )}
        </div>
      </PageHeader>

      <Tabs
        value={activeTab}
        onValueChange={(value) => setActiveTab(value as PlanningTab)}
        className="flex min-h-0 flex-1 flex-col overflow-hidden"
      >
        <PageToolbar innerClassName="flex flex-wrap items-center justify-between gap-2.5">
          <TabsList variant="segmented" aria-label="Planning sections" className="h-7 p-0.5">
            <TabsTrigger value="budgets" className="h-6 px-2.5 text-[11px]">
              <span>Budgets</span>
              <Badge tone="neutral" mono size="xs">
                {budgets.length}
              </Badge>
            </TabsTrigger>
            <TabsTrigger value="scheduled" className="h-6 px-2.5 text-[11px]">
              <span>Scheduled</span>
              {dueScheduledQueue.length > 0 ? (
                <Badge tone="warning" mono size="xs">
                  {dueScheduledQueue.length} due
                </Badge>
              ) : (
                <Badge tone="neutral" mono size="xs">
                  {scheduledEntries.length}
                </Badge>
              )}
            </TabsTrigger>
          </TabsList>

          {activeTab === "scheduled" && (
            <div className="flex items-center gap-2">
              <SegmentedControl
                ariaLabel="Scheduled view mode"
                options={SCHEDULED_VIEW_MODE_OPTIONS}
                value={scheduledViewMode}
                onValueChange={setScheduledViewMode}
              />
              <span className="hidden font-mono text-[11px] text-ink-muted sm:inline">
                {scheduledEntries.length} total
              </span>
            </div>
          )}
        </PageToolbar>

        <PageBody
          scroll={activeTab === "scheduled" && scheduledViewMode === "calendar" ? "none" : "panel"}
        >
          <TabsContent value="budgets" className="mt-0 data-[state=inactive]:hidden">
            <BudgetsTabPanel
              budgets={budgets}
              asOfDate={budgetAsOfDate}
              onAsOfDateChange={setBudgetAsOfDate}
              privacyMode={privacyMode}
              isLoading={budgetsQuery.isLoading}
              isError={budgetsQuery.isError}
              error={budgetsQuery.error}
              onRetry={() => void budgetsQuery.refetch()}
              onCreateBudget={() => {
                setEditingBudget(null);
                setBudgetModalOpen(true);
              }}
              onEditBudget={(budget) => {
                setEditingBudget(budget);
                setBudgetModalOpen(true);
              }}
            />
          </TabsContent>

          <TabsContent
            value="scheduled"
            className={cn(
              "mt-0 data-[state=inactive]:hidden",
              scheduledViewMode === "calendar" && "flex min-h-0 flex-1 flex-col overflow-hidden",
            )}
          >
            <ScheduledTabPanel
              scheduledEntries={scheduledEntries}
              dueScheduledQueue={dueScheduledQueue}
              currencyByCode={currencyByCode}
              resolvedBaseCurrency={resolvedBaseCurrency}
              privacyMode={privacyMode}
              isLoading={scheduledQuery.isLoading}
              isError={scheduledQuery.isError}
              error={scheduledQuery.error}
              onRetry={() => void scheduledQuery.refetch()}
              onCreateSchedule={() => {
                setEditingScheduled(null);
                setInitialScheduledDueDate(null);
                setScheduledModalOpen(true);
              }}
              onCreateScheduleOnDate={(isoDate) => {
                setEditingScheduled(null);
                setInitialScheduledDueDate(isoDate);
                setScheduledModalOpen(true);
              }}
              onEditSchedule={(item) => {
                setEditingScheduled(item);
                setInitialScheduledDueDate(null);
                setScheduledModalOpen(true);
              }}
              viewMode={scheduledViewMode}
              onViewModeChange={setScheduledViewMode}
              hideViewSwitcher
            />
          </TabsContent>
        </PageBody>
      </Tabs>

      <BudgetModal
        open={budgetModalOpen}
        onOpenChange={(nextOpen) => {
          setBudgetModalOpen(nextOpen);
          if (!nextOpen) {
            setEditingBudget(null);
          }
        }}
        editingBudget={editingBudget}
        existingPaths={existingPaths}
        baseCurrency={resolvedBaseCurrency}
      />

      <ScheduledModal
        open={scheduledModalOpen}
        onOpenChange={(nextOpen) => {
          setScheduledModalOpen(nextOpen);
          if (!nextOpen) {
            setEditingScheduled(null);
            setInitialScheduledDueDate(null);
          }
        }}
        editingScheduled={editingScheduled}
        initialNextDueDate={initialScheduledDueDate}
        accounts={accounts}
        currencies={currencies}
        tags={tags}
        baseCurrency={resolvedBaseCurrency}
      />
    </PageFrame>
  );
}
