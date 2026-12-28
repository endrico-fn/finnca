import { useCallback } from "react";
import { type DrilldownDateRange, useUiStore } from "@/stores/uiStore";

interface ReportDrilldownInput {
  accountsByPath: ReadonlyMap<string, string>;
  usesPeriodRange: boolean;
  validRange: boolean;
  validAsOf: boolean;
  dateFrom: string;
  dateTo: string;
  asOfDate: string;
}

export function useReportDrilldown(input: ReportDrilldownInput) {
  const openAccountRegister = useUiStore((state) => state.openAccountRegister);
  const openLedgerForAccount = useUiStore((state) => state.openLedgerForAccount);

  return useCallback(
    (accountPath: string) => {
      const range: DrilldownDateRange | null = input.usesPeriodRange
        ? input.validRange
          ? { dateFrom: input.dateFrom, dateTo: input.dateTo }
          : null
        : input.validAsOf
          ? { dateFrom: "", dateTo: input.asOfDate }
          : null;
      const exactAccountId = input.accountsByPath.get(accountPath);
      if (exactAccountId) {
        openAccountRegister(exactAccountId, range);
        return;
      }
      openLedgerForAccount(accountPath, range);
    },
    [
      input.accountsByPath,
      input.asOfDate,
      input.dateFrom,
      input.dateTo,
      input.usesPeriodRange,
      input.validAsOf,
      input.validRange,
      openAccountRegister,
      openLedgerForAccount,
    ],
  );
}
