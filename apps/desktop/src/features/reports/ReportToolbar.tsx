import { EyeOff, GitCompareArrows, Layers, Search, X } from "lucide-react";
import { PageToolbar } from "@/components/shell";
import {
  Button,
  DateInput,
  Input,
  SegmentedControl,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  TabsList,
  TabsTrigger,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui";
import type { CurrencyDef, TagItem } from "@/lib/bindings";
import { INCOME_VIEW_MODE_OPTIONS } from "./IncomeStatementTab";
import {
  ALL_FILTER_VALUE,
  type DatePreset,
  type ReportFilterActions,
  type ReportFilters,
} from "./useReportFilters";

interface ReportToolbarProps {
  filters: ReportFilters;
  actions: ReportFilterActions;
  supportsStatementControls: boolean;
  usesPeriodRange: boolean;
  tags: TagItem[];
  currencies: CurrencyDef[];
}

const DATE_PRESETS: readonly DatePreset[] = ["MTD", "QTD", "YTD"];

export function ReportToolbar({
  filters,
  actions,
  supportsStatementControls,
  usesPeriodRange,
  tags,
  currencies,
}: ReportToolbarProps) {
  return (
    <PageToolbar innerClassName="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <TabsListSlot
          activeTab={filters.activeTab}
          incomeViewMode={filters.incomeViewMode}
          onIncomeViewModeChange={actions.setIncomeViewMode}
        />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {supportsStatementControls && (
            <>
              <Input
                inputSize="sm"
                mono
                value={filters.statementSearch}
                onChange={(event) => actions.setStatementSearch(event.target.value)}
                placeholder="Filter path..."
                aria-label="Filter statement accounts"
                containerClassName="w-[144px]"
                leadingSlot={<Search aria-hidden="true" className="h-3 w-3" />}
                trailingSlot={
                  filters.statementSearch.length > 0 ? (
                    <button
                      type="button"
                      aria-label="Clear statement filter"
                      onClick={() => actions.setStatementSearch("")}
                      className="inline-flex h-4 w-4 items-center justify-center rounded-xs text-ink-muted hover:text-ink cursor-pointer"
                    >
                      <X aria-hidden="true" className="h-3 w-3" />
                    </button>
                  ) : undefined
                }
              />
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    size="xs"
                    variant={filters.groupByParent ? "primary" : "secondary"}
                    aria-label="Group"
                    aria-pressed={filters.groupByParent}
                    className="h-7 w-7 px-0"
                    onClick={() => actions.setGroupByParent((prev) => !prev)}
                  >
                    <Layers aria-hidden="true" className="h-3.5 w-3.5" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Group by parent path</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    size="xs"
                    variant={filters.hideZeroBalances ? "primary" : "secondary"}
                    aria-label="Hide Zero"
                    aria-pressed={filters.hideZeroBalances}
                    className="h-7 w-7 px-0"
                    onClick={() => actions.setHideZeroBalances((prev) => !prev)}
                  >
                    <EyeOff aria-hidden="true" className="h-3.5 w-3.5" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Hide zero-balance accounts</TooltipContent>
              </Tooltip>
            </>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {usesPeriodRange ? (
            <>
              <div className="flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className="font-mono text-caption uppercase tracking-wider text-ink-muted"
                >
                  From
                </span>
                <DateInput
                  id="reports-date-from"
                  ariaLabel="From Date"
                  inputSize="sm"
                  value={filters.dateFrom}
                  onValueChange={actions.setDateFrom}
                  containerClassName="w-[126px]"
                />
              </div>
              <div className="flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className="font-mono text-caption uppercase tracking-wider text-ink-muted"
                >
                  To
                </span>
                <DateInput
                  id="reports-date-to"
                  ariaLabel="To Date"
                  inputSize="sm"
                  value={filters.dateTo}
                  onValueChange={actions.setDateTo}
                  containerClassName="w-[126px]"
                />
              </div>
              <div className="inline-flex items-center rounded-xs border border-hairline bg-canvas p-0.5">
                {DATE_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => actions.applyPreset(preset)}
                    className="h-6 rounded-xs px-2 font-mono text-caption font-medium text-ink-secondary transition-colors hover:bg-hover hover:text-ink cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                  >
                    {preset}
                  </button>
                ))}
              </div>
              {filters.activeTab === "income" && filters.incomeViewMode === "summary" && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      type="button"
                      size="xs"
                      variant={filters.comparePrior ? "primary" : "secondary"}
                      aria-label="Compare Prior Period"
                      aria-pressed={filters.comparePrior}
                      className="h-7 w-7 px-0"
                      onClick={() => actions.setComparePrior((prev) => !prev)}
                    >
                      <GitCompareArrows aria-hidden="true" className="h-3.5 w-3.5" />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>Compare prior period</TooltipContent>
                </Tooltip>
              )}

              <Select value={filters.selectedTag} onValueChange={actions.setSelectedTag}>
                <SelectTrigger
                  aria-label="Filter report by tag"
                  className="h-7 w-[108px] text-label"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL_FILTER_VALUE}>All Tags</SelectItem>
                  {tags.map((tag) => (
                    <SelectItem key={tag.id} value={tag.name}>
                      #{tag.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>

              <Select value={filters.selectedCurrency} onValueChange={actions.setSelectedCurrency}>
                <SelectTrigger
                  aria-label="Filter report by currency"
                  className="h-7 w-[94px] font-mono text-label"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL_FILTER_VALUE}>All CCY</SelectItem>
                  {currencies.map((currency) => (
                    <SelectItem key={currency.code} value={currency.code}>
                      {currency.code}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </>
          ) : (
            <div className="flex items-center gap-1.5">
              <span
                aria-hidden="true"
                className="font-mono text-caption uppercase tracking-wider text-ink-muted"
              >
                As of
              </span>
              <DateInput
                id="reports-as-of-date"
                ariaLabel="As of Date"
                inputSize="sm"
                value={filters.asOfDate}
                onValueChange={actions.setAsOfDate}
                containerClassName="w-[132px]"
              />
            </div>
          )}
        </div>
      </div>
    </PageToolbar>
  );
}

interface TabsListSlotProps {
  activeTab: ReportFilters["activeTab"];
  incomeViewMode: ReportFilters["incomeViewMode"];
  onIncomeViewModeChange: ReportFilterActions["setIncomeViewMode"];
}

function TabsListSlot({ activeTab, incomeViewMode, onIncomeViewModeChange }: TabsListSlotProps) {
  return (
    <>
      <TabsList variant="segmented" aria-label="Financial statement views" className="h-7 p-0.5">
        <TabsTrigger value="income" className="h-6 px-2.5 text-label">
          Income Statement
        </TabsTrigger>
        <TabsTrigger value="balance" className="h-6 px-2.5 text-label">
          Balance Sheet
        </TabsTrigger>
        <TabsTrigger value="cashflow" className="h-6 px-2.5 text-label">
          Cash Flow
        </TabsTrigger>
        <TabsTrigger value="trial" className="h-6 px-2.5 text-label">
          Trial Balance
        </TabsTrigger>
        <TabsTrigger value="analytics" className="h-6 px-2.5 text-label">
          Visual Analytics
        </TabsTrigger>
      </TabsList>

      {activeTab === "income" && (
        <SegmentedControl
          ariaLabel="Income statement layout"
          options={INCOME_VIEW_MODE_OPTIONS}
          value={incomeViewMode}
          onValueChange={onIncomeViewModeChange}
        />
      )}
    </>
  );
}
