import { AlertBanner, KpiCard, type KpiCardProps, LoadingState } from "@/components/ui";
import type { StatementLine_Serialize } from "@/lib/bindings";
import { PRIVACY_MASK } from "@/lib/money";
import { matchesFuzzyPath } from "@/lib/pathFilter";

export { KpiCard as ReportKpiCard, type KpiCardProps as ReportKpiCardProps };

export interface ReportErrorAlertProps {
  message: string;
  onRetry: () => void;
}

export function ReportErrorAlert({ message, onRetry }: ReportErrorAlertProps) {
  return (
    <AlertBanner tone="negative" onRetry={onRetry} className="shrink-0">
      {message}
    </AlertBanner>
  );
}

export interface ReportLoadingStateProps {
  label: string;
}

export function ReportLoadingState({ label }: ReportLoadingStateProps) {
  return <LoadingState framed label={label} />;
}

export interface ShareRatioResult {
  pct: number | null;
  label: string;
}

export function computeShareRatio(
  partMinor: number,
  totalMinor: number,
  privacyMode: boolean,
): ShareRatioResult {
  if (privacyMode) {
    return { pct: null, label: PRIVACY_MASK };
  }
  if (totalMinor === 0) {
    return { pct: null, label: "—" };
  }
  const pct = (partMinor / totalMinor) * 100;
  if (!Number.isFinite(pct)) {
    return { pct: null, label: "—" };
  }
  return { pct, label: `${pct.toFixed(1)}%` };
}

export interface StatementPathGroup {
  groupPath: string;
  baseMinor: number;
  priorBaseMinor: number | null;
  lines: StatementLine_Serialize[];
}

export function filterStatementLines(
  lines: readonly StatementLine_Serialize[],
  searchQuery: string,
  hideZeroBalances: boolean,
): StatementLine_Serialize[] {
  const trimmed = searchQuery.trim();
  return lines.filter((line) => {
    if (hideZeroBalances && line.baseMinor === 0 && (line.priorBaseMinor ?? 0) === 0) {
      return false;
    }
    if (trimmed.length > 0 && !matchesFuzzyPath(line.path, trimmed)) {
      return false;
    }
    return true;
  });
}

export function groupStatementLinesByParent(
  lines: readonly StatementLine_Serialize[],
): StatementPathGroup[] {
  const groups = new Map<string, StatementPathGroup>();
  for (const line of lines) {
    const segments = line.path.split(":").filter(Boolean);
    const groupPath = segments.length >= 3 ? `${segments[0]}:${segments[1]}` : line.path;
    const existing = groups.get(groupPath);
    if (existing) {
      existing.baseMinor += line.baseMinor;
      if (line.priorBaseMinor !== null) {
        existing.priorBaseMinor = (existing.priorBaseMinor ?? 0) + line.priorBaseMinor;
      }
      existing.lines.push(line);
    } else {
      groups.set(groupPath, {
        groupPath,
        baseMinor: line.baseMinor,
        priorBaseMinor: line.priorBaseMinor,
        lines: [line],
      });
    }
  }
  return Array.from(groups.values());
}
