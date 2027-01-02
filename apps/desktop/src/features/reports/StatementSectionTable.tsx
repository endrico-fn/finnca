import { ChevronDown, ChevronRight } from "lucide-react";
import { Fragment, useMemo, useState } from "react";
import { AccountPathDisplay, Badge, Panel, PanelHeader } from "@/components/ui";
import type { StatementLine_Serialize } from "@/lib/bindings";
import { cn } from "@/lib/cn";
import { formatPercentageValue, getDeltaBadgeTone } from "@/lib/dates";
import { activateOnEnterOrSpace } from "@/lib/dom";
import { formatMinorMoney } from "@/lib/format";
import {
  computeShareRatio,
  filterStatementLines,
  groupStatementLinesByParent,
} from "./ReportPrimitives";

export interface StatementSectionTableProps {
  title: string;
  emptyText: string;
  lines: readonly StatementLine_Serialize[];
  totalLabel: string;
  totalMinor: number;
  baseCurrency: string;
  baseSymbol: string;
  baseExponent: number;
  privacyMode: boolean;
  searchQuery?: string;
  groupByParent?: boolean;
  hideZeroBalances?: boolean;
  barToneClass?: string;
  showShareBar?: boolean;
  compactPaths?: boolean;
  comparePrior?: boolean;
  invertDeltaPolarity?: boolean;
  onDrilldownPath: (accountPath: string) => void;
}

export function StatementSectionTable({
  title,
  emptyText,
  lines,
  totalLabel,
  totalMinor,
  baseCurrency,
  baseSymbol,
  baseExponent,
  privacyMode,
  searchQuery = "",
  groupByParent = false,
  hideZeroBalances = false,
  barToneClass = "bg-accent",
  showShareBar = false,
  compactPaths = false,
  comparePrior = false,
  invertDeltaPolarity = false,
  onDrilldownPath,
}: StatementSectionTableProps) {
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});

  const visibleLines = useMemo(
    () => filterStatementLines(lines, searchQuery, hideZeroBalances),
    [lines, searchQuery, hideZeroBalances],
  );

  const grouped = useMemo(
    () => (groupByParent ? groupStatementLinesByParent(visibleLines) : []),
    [groupByParent, visibleLines],
  );

  const toggleGroup = (groupPath: string) => {
    setCollapsedGroups((prev) => ({ ...prev, [groupPath]: !prev[groupPath] }));
  };

  const renderLeafRow = (line: StatementLine_Serialize, indented = false) => {
    const showNative =
      line.nativeCurrency &&
      line.nativeCurrency !== baseCurrency &&
      line.nativeMinor !== null &&
      line.nativeExponent !== null &&
      line.nativeSymbol !== null;
    const share = computeShareRatio(Math.abs(line.baseMinor), Math.abs(totalMinor), privacyMode);
    const barWidth =
      share.pct !== null ? Math.max(2, Math.min(100, share.pct)) : privacyMode ? 35 : 0;

    return (
      <tr
        key={line.path}
        tabIndex={0}
        onKeyDown={activateOnEnterOrSpace(() => onDrilldownPath(line.path))}
        onClick={() => onDrilldownPath(line.path)}
        className="cursor-pointer transition-colors duration-micro hover:bg-hover/60 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-accent"
      >
        <td
          className={cn(
            "py-[var(--space-cell-y)] pr-[var(--space-cell-x)]",
            indented ? "pl-8" : "pl-[var(--space-cell-x)]",
          )}
        >
          <AccountPathDisplay path={line.path} compact={compactPaths} />
        </td>
        <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right font-mono text-label text-ink-muted tabular-nums">
          {showShareBar ? (
            <div className="flex items-center justify-end gap-2">
              <div className="hidden h-1 w-14 overflow-hidden rounded-xs bg-canvas sm:block">
                <div
                  className={cn("h-full rounded-none", barToneClass)}
                  style={{ width: `${barWidth}%` }}
                />
              </div>
              <span className="w-12 text-right">{share.label}</span>
            </div>
          ) : (
            share.label
          )}
        </td>
        <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right font-mono text-label text-ink-muted tabular-nums">
          {showNative &&
          line.nativeMinor !== null &&
          line.nativeExponent !== null &&
          line.nativeSymbol !== null
            ? formatMinorMoney(line.nativeMinor, line.nativeExponent, line.nativeSymbol, {
                privacyBlur: privacyMode,
              })
            : "—"}
        </td>
        <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right font-mono font-medium text-ink tabular-nums">
          {formatMinorMoney(line.baseMinor, baseExponent, baseSymbol, {
            privacyBlur: privacyMode,
          })}
        </td>
        {comparePrior && (
          <>
            <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right font-mono text-ink-secondary tabular-nums">
              {line.priorBaseMinor !== null
                ? formatMinorMoney(line.priorBaseMinor, baseExponent, baseSymbol, {
                    privacyBlur: privacyMode,
                  })
                : "—"}
            </td>
            <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right">
              {line.deltaPct ? (
                <Badge
                  tone={
                    privacyMode ? "neutral" : getDeltaBadgeTone(line.deltaPct, invertDeltaPolarity)
                  }
                  mono
                  size="xs"
                >
                  {formatPercentageValue(line.deltaPct, privacyMode)}
                </Badge>
              ) : (
                <span className="font-mono text-ink-muted">—</span>
              )}
            </td>
          </>
        )}
      </tr>
    );
  };

  return (
    <Panel className="flex h-full min-h-0 flex-col overflow-hidden">
      <PanelHeader
        className="shrink-0"
        title={
          <span className="inline-flex items-center gap-2">
            <span>{title}</span>
            <Badge tone="neutral" mono size="xs">
              {visibleLines.length}
            </Badge>
          </span>
        }
        actions={
          <span className="font-mono text-xs font-semibold text-ink tabular-nums">
            {formatMinorMoney(totalMinor, baseExponent, baseSymbol, { privacyBlur: privacyMode })}
          </span>
        }
      />

      <div className="min-h-0 flex-1 overflow-auto">
        <table className="w-full border-collapse text-left text-xs">
          <thead className="sticky top-0 z-[var(--z-sticky)] bg-elevated">
            <tr className="border-b border-hairline font-mono text-caption uppercase tracking-wider text-ink-muted">
              <th className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] font-medium">
                Account Path
              </th>
              <th
                className={cn(
                  "px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right font-medium",
                  showShareBar ? "w-36" : "w-20",
                )}
              >
                Share
              </th>
              <th className="w-28 px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right font-medium">
                Native
              </th>
              <th className="w-32 px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right font-medium">
                Base ({baseCurrency})
              </th>
              {comparePrior && (
                <>
                  <th className="w-32 px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right font-medium">
                    Prior ({baseCurrency})
                  </th>
                  <th className="w-24 px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right font-medium">
                    Delta
                  </th>
                </>
              )}
            </tr>
          </thead>
          <tbody className="divide-y divide-hairline">
            {groupByParent
              ? grouped.map((group) => {
                  const isMulti = group.lines.length > 1;
                  if (!isMulti) {
                    const onlyLine = group.lines[0];
                    return onlyLine ? renderLeafRow(onlyLine, false) : null;
                  }
                  const isCollapsed = Boolean(collapsedGroups[group.groupPath]);
                  const share = computeShareRatio(
                    Math.abs(group.baseMinor),
                    Math.abs(totalMinor),
                    privacyMode,
                  );
                  const groupDeltaPct =
                    group.priorBaseMinor !== null && group.priorBaseMinor !== 0
                      ? (
                          ((group.baseMinor - group.priorBaseMinor) /
                            Math.abs(group.priorBaseMinor)) *
                          100
                        ).toFixed(1)
                      : null;
                  return (
                    <Fragment key={group.groupPath}>
                      <tr
                        tabIndex={0}
                        aria-expanded={!isCollapsed}
                        onKeyDown={activateOnEnterOrSpace(() => toggleGroup(group.groupPath))}
                        onClick={() => toggleGroup(group.groupPath)}
                        className="cursor-pointer bg-elevated/35 transition-colors hover:bg-hover/60 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-accent"
                      >
                        <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)]">
                          <div className="flex items-center gap-1.5">
                            {isCollapsed ? (
                              <ChevronRight className="h-3.5 w-3.5 shrink-0 text-ink-muted" />
                            ) : (
                              <ChevronDown className="h-3.5 w-3.5 shrink-0 text-ink-muted" />
                            )}
                            <AccountPathDisplay path={group.groupPath} compact={compactPaths} />
                            <Badge tone="neutral" mono size="xs">
                              {group.lines.length}
                            </Badge>
                          </div>
                        </td>
                        <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right font-mono text-label text-ink-muted tabular-nums">
                          {share.label}
                        </td>
                        <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right font-mono text-label text-ink-muted">
                          —
                        </td>
                        <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right font-mono font-semibold text-ink tabular-nums">
                          {formatMinorMoney(group.baseMinor, baseExponent, baseSymbol, {
                            privacyBlur: privacyMode,
                          })}
                        </td>
                        {comparePrior && (
                          <>
                            <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right font-mono text-ink-secondary tabular-nums">
                              {group.priorBaseMinor !== null
                                ? formatMinorMoney(group.priorBaseMinor, baseExponent, baseSymbol, {
                                    privacyBlur: privacyMode,
                                  })
                                : "—"}
                            </td>
                            <td className="px-[var(--space-cell-x)] py-[var(--space-cell-y)] text-right">
                              {groupDeltaPct ? (
                                <Badge
                                  tone={
                                    privacyMode
                                      ? "neutral"
                                      : getDeltaBadgeTone(groupDeltaPct, invertDeltaPolarity)
                                  }
                                  mono
                                  size="xs"
                                >
                                  {formatPercentageValue(groupDeltaPct, privacyMode)}
                                </Badge>
                              ) : (
                                <span className="font-mono text-ink-muted">—</span>
                              )}
                            </td>
                          </>
                        )}
                      </tr>
                      {!isCollapsed && group.lines.map((line) => renderLeafRow(line, true))}
                    </Fragment>
                  );
                })
              : visibleLines.map((line) => renderLeafRow(line, false))}

            {visibleLines.length === 0 && (
              <tr>
                <td
                  colSpan={comparePrior ? 6 : 4}
                  className="px-4 py-10 text-center text-xs text-ink-muted"
                >
                  {searchQuery.trim().length > 0
                    ? "No accounts match the active statement filter."
                    : emptyText}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="flex shrink-0 items-center justify-between border-t border-hairline-strong bg-canvas/70 px-4 py-2 text-xs font-medium">
        <span className="text-ink">{totalLabel}</span>
        <span className="font-mono text-ink tabular-nums">
          {formatMinorMoney(totalMinor, baseExponent, baseSymbol, {
            privacyBlur: privacyMode,
          })}
        </span>
      </div>
    </Panel>
  );
}
