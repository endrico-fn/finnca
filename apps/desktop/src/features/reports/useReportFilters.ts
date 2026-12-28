import type { Dispatch, SetStateAction } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  getFiscalYearStartIsoDate,
  getMonthStartIsoDate,
  getTodayIsoDate,
  isValidIsoDate,
} from "@/lib/dates";
import type { IncomeViewMode } from "./IncomeStatementTab";

export type ReportTabId = "income" | "balance" | "cashflow" | "trial" | "analytics";
export type DatePreset = "MTD" | "QTD" | "YTD";

export interface ReportFilters {
  activeTab: ReportTabId;
  incomeViewMode: IncomeViewMode;
  dateFrom: string;
  dateTo: string;
  asOfDate: string;
  comparePrior: boolean;
  selectedTag: string;
  selectedCurrency: string;
  statementSearch: string;
  groupByParent: boolean;
  hideZeroBalances: boolean;
}

export interface ReportFilterActions {
  setActiveTab: Dispatch<SetStateAction<ReportTabId>>;
  setIncomeViewMode: Dispatch<SetStateAction<IncomeViewMode>>;
  setDateFrom: (value: string) => void;
  setDateTo: (value: string) => void;
  setAsOfDate: Dispatch<SetStateAction<string>>;
  setComparePrior: Dispatch<SetStateAction<boolean>>;
  setSelectedTag: Dispatch<SetStateAction<string>>;
  setSelectedCurrency: Dispatch<SetStateAction<string>>;
  setStatementSearch: Dispatch<SetStateAction<string>>;
  setGroupByParent: Dispatch<SetStateAction<boolean>>;
  setHideZeroBalances: Dispatch<SetStateAction<boolean>>;
  applyPreset: (preset: DatePreset) => void;
}

export interface ReportFilterDerived {
  activeTagFilter: string | null;
  activeCurrencyFilter: string | null;
  validRange: boolean;
  validAsOf: boolean;
  usesPeriodRange: boolean;
  supportsStatementControls: boolean;
  showDateRangeWarning: boolean;
}

export interface ReportFilterBundle {
  filters: ReportFilters;
  actions: ReportFilterActions;
  derived: ReportFilterDerived;
}

export const ALL_FILTER_VALUE = "__ALL__";

function getQuarterStartIsoDate(isoDate: string): string {
  const safeDate = isValidIsoDate(isoDate) ? isoDate : getTodayIsoDate();
  const year = safeDate.slice(0, 4);
  const month = Number(safeDate.slice(5, 7));
  const qStartMonth = Math.floor((month - 1) / 3) * 3 + 1;
  return `${year}-${String(qStartMonth).padStart(2, "0")}-01`;
}

export function useReportFilters(fiscalYearStartMonth: number): ReportFilterBundle {
  const [today] = useState<string>(() => getTodayIsoDate());
  const [activeTab, setActiveTab] = useState<ReportTabId>("income");
  const [incomeViewMode, setIncomeViewMode] = useState<IncomeViewMode>("summary");
  const [dateFrom, setDateFrom] = useState<string>(() =>
    getFiscalYearStartIsoDate(today, fiscalYearStartMonth),
  );
  const [dateTo, setDateTo] = useState<string>(today);
  const [asOfDate, setAsOfDate] = useState<string>(today);
  const [comparePrior, setComparePrior] = useState<boolean>(false);
  const [selectedTag, setSelectedTag] = useState<string>(ALL_FILTER_VALUE);
  const [selectedCurrency, setSelectedCurrency] = useState<string>(ALL_FILTER_VALUE);
  const [statementSearch, setStatementSearch] = useState<string>("");
  const [groupByParent, setGroupByParent] = useState<boolean>(false);
  const [hideZeroBalances, setHideZeroBalances] = useState<boolean>(false);
  const hasCustomDateRangeRef = useRef(false);

  useEffect(() => {
    if (!hasCustomDateRangeRef.current) {
      setDateFrom(getFiscalYearStartIsoDate(today, fiscalYearStartMonth));
    }
  }, [fiscalYearStartMonth, today]);

  const handleDateFromChange = useCallback((value: string) => {
    hasCustomDateRangeRef.current = true;
    setDateFrom(value);
  }, []);

  const handleDateToChange = useCallback((value: string) => {
    hasCustomDateRangeRef.current = true;
    setDateTo(value);
  }, []);

  const handleApplyPreset = useCallback(
    (preset: DatePreset) => {
      hasCustomDateRangeRef.current = true;
      const currentToday = getTodayIsoDate();
      setDateTo(currentToday);
      if (preset === "MTD") {
        setDateFrom(getMonthStartIsoDate(currentToday));
      } else if (preset === "QTD") {
        setDateFrom(getQuarterStartIsoDate(currentToday));
      } else {
        setDateFrom(getFiscalYearStartIsoDate(currentToday, fiscalYearStartMonth));
      }
    },
    [fiscalYearStartMonth],
  );

  const activeTagFilter = selectedTag === ALL_FILTER_VALUE ? null : selectedTag;
  const activeCurrencyFilter = selectedCurrency === ALL_FILTER_VALUE ? null : selectedCurrency;
  const validRange = isValidIsoDate(dateFrom) && isValidIsoDate(dateTo) && dateFrom <= dateTo;
  const validAsOf = isValidIsoDate(asOfDate);
  const usesPeriodRange =
    activeTab === "income" || activeTab === "cashflow" || activeTab === "analytics";
  const supportsStatementControls = activeTab === "income" || activeTab === "balance";
  const showDateRangeWarning = (usesPeriodRange && !validRange) || (!usesPeriodRange && !validAsOf);

  return {
    filters: {
      activeTab,
      incomeViewMode,
      dateFrom,
      dateTo,
      asOfDate,
      comparePrior,
      selectedTag,
      selectedCurrency,
      statementSearch,
      groupByParent,
      hideZeroBalances,
    },
    actions: {
      setActiveTab,
      setIncomeViewMode,
      setDateFrom: handleDateFromChange,
      setDateTo: handleDateToChange,
      setAsOfDate,
      setComparePrior,
      setSelectedTag,
      setSelectedCurrency,
      setStatementSearch,
      setGroupByParent,
      setHideZeroBalances,
      applyPreset: handleApplyPreset,
    },
    derived: {
      activeTagFilter,
      activeCurrencyFilter,
      validRange,
      validAsOf,
      usesPeriodRange,
      supportsStatementControls,
      showDateRangeWarning,
    },
  };
}
