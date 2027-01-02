import {
  BarChart,
  type BarSeriesOption,
  HeatmapChart,
  type HeatmapSeriesOption,
  LineChart,
  type LineSeriesOption,
  TreemapChart,
  type TreemapSeriesOption,
} from "echarts/charts";
import {
  CalendarComponent,
  type CalendarComponentOption,
  GridComponent,
  type GridComponentOption,
  LegendComponent,
  type LegendComponentOption,
  TooltipComponent,
  type TooltipComponentOption,
  VisualMapComponent,
  type VisualMapComponentOption,
} from "echarts/components";
import * as echarts from "echarts/core";
import { CanvasRenderer } from "echarts/renderers";
import { useEffect, useMemo, useRef, useState } from "react";
import { buildChartTable } from "@/lib/chartTable";
import { cn } from "@/lib/cn";
import { PRIVACY_MASK } from "@/lib/money";
import { useUiStore } from "@/stores/uiStore";

echarts.use([
  LineChart,
  BarChart,
  TreemapChart,
  HeatmapChart,
  GridComponent,
  TooltipComponent,
  LegendComponent,
  VisualMapComponent,
  CalendarComponent,
  CanvasRenderer,
]);

export type FinncaChartOption = echarts.ComposeOption<
  | LineSeriesOption
  | BarSeriesOption
  | TreemapSeriesOption
  | HeatmapSeriesOption
  | GridComponentOption
  | TooltipComponentOption
  | LegendComponentOption
  | VisualMapComponentOption
  | CalendarComponentOption
>;

export interface FinncaChartProps {
  option: FinncaChartOption;
  ariaLabel: string;
  height?: number | string;
  className?: string;
  loading?: boolean;
  empty?: boolean;
  emptyMessage?: string;
  testId?: string;
}

function isCanvas2dAvailable(): boolean {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return false;
  }
  try {
    const probe = document.createElement("canvas");
    return Boolean(probe.getContext?.("2d"));
  } catch {
    return false;
  }
}

export function FinncaChart({
  option,
  ariaLabel,
  height = 260,
  className,
  loading = false,
  empty = false,
  emptyMessage = "No chart data available for the selected range.",
  testId,
}: FinncaChartProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<echarts.EChartsType | null>(null);
  const animationLevel = useUiStore((state) => state.animationLevel);
  const privacyMode = useUiStore((state) => state.privacyMode);
  const [canvasSupported, setCanvasSupported] = useState<boolean>(() => isCanvas2dAvailable());
  const [showTable, setShowTable] = useState(false);
  const tableData = useMemo(() => buildChartTable(option), [option]);

  useEffect(() => {
    if (!showTable) {
      chartRef.current?.resize();
    }
  }, [showTable]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container || loading || empty || !canvasSupported) {
      // The chart container unmounts for loading/empty/fallback states: dispose the
      // instance so it never keeps rendering into a detached DOM node.
      if (chartRef.current) {
        chartRef.current.dispose();
        chartRef.current = null;
      }
      return;
    }

    let instance = chartRef.current;
    if (!instance) {
      try {
        instance = echarts.init(container, undefined, { renderer: "canvas" });
        chartRef.current = instance;
      } catch {
        setCanvasSupported(false);
        return;
      }
    }

    try {
      const resolvedOption =
        animationLevel === "Reduced" ? { ...option, animation: false } : option;
      instance.setOption(resolvedOption, { notMerge: true, lazyUpdate: false });
    } catch {
      setCanvasSupported(false);
    }
  }, [option, loading, empty, canvasSupported, animationLevel]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container || loading || empty || !canvasSupported) {
      return;
    }

    const observer =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => {
            chartRef.current?.resize();
          })
        : null;

    observer?.observe(container);

    return () => {
      observer?.disconnect();
    };
  }, [loading, empty, canvasSupported]);

  useEffect(() => {
    return () => {
      if (chartRef.current) {
        chartRef.current.dispose();
        chartRef.current = null;
      }
    };
  }, []);

  const heightStyle = typeof height === "number" ? `${height}px` : height;

  if (loading) {
    return (
      <div
        role="status"
        aria-live="polite"
        aria-label={ariaLabel}
        data-testid={testId}
        style={{ height: heightStyle }}
        className={cn(
          "flex w-full items-center justify-center rounded-xs border border-hairline bg-canvas/50 font-mono text-label text-ink-muted",
          className,
        )}
      >
        Loading chart telemetry...
      </div>
    );
  }

  if (empty) {
    return (
      <div
        role="status"
        aria-live="polite"
        aria-label={ariaLabel}
        data-testid={testId}
        data-chart-empty="true"
        style={{ height: heightStyle }}
        className={cn(
          "flex w-full items-center justify-center rounded-xs border border-dashed border-hairline bg-canvas/40 px-4 text-center text-xs text-ink-muted",
          className,
        )}
      >
        {emptyMessage}
      </div>
    );
  }

  return (
    <div
      style={{ height: heightStyle }}
      className={cn("relative w-full overflow-hidden", className)}
    >
      {tableData && (
        <button
          type="button"
          aria-pressed={showTable}
          onClick={() => setShowTable((previous) => !previous)}
          className="absolute right-1 top-1 z-[var(--z-sticky)] inline-flex h-6 min-w-8 cursor-pointer items-center justify-center rounded-xs border border-hairline bg-surface/90 px-2 font-mono text-label text-ink-secondary hover:border-hairline-strong hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          {showTable ? "Chart" : "Table"}
        </button>
      )}
      <div
        ref={containerRef}
        role="img"
        aria-label={ariaLabel}
        aria-hidden={showTable || undefined}
        data-testid={testId}
        data-chart-fallback={canvasSupported ? undefined : "true"}
        className="h-full w-full"
      >
        {!canvasSupported && (
          <div className="flex h-full w-full items-center justify-center rounded-xs border border-hairline bg-canvas/40 px-4 text-center font-mono text-label text-ink-muted">
            {ariaLabel}
          </div>
        )}
      </div>
      {showTable && tableData && (
        <div className="absolute inset-0 overflow-auto bg-surface p-2 pt-8">
          <table className="w-full border-collapse font-mono text-caption">
            <caption className="sr-only">{ariaLabel}</caption>
            <thead>
              <tr>
                {tableData.columns.map((column) => (
                  <th
                    key={column}
                    scope="col"
                    className="border-b border-hairline px-1.5 py-1 text-left font-medium text-ink-secondary"
                  >
                    {column}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {tableData.rows.map((row) => (
                <tr
                  key={row
                    .map(
                      (cell, cellIndex) => `${tableData.columns[cellIndex] ?? cellIndex}:${cell}`,
                    )
                    .join("|")}
                  className="border-b border-hairline/60"
                >
                  {row.map((cell, cellIndex) => (
                    <td
                      key={`${tableData.columns[cellIndex] ?? cellIndex}-${cell}`}
                      className="px-1.5 py-1 tabular-nums text-ink"
                    >
                      {privacyMode && cellIndex > 0 ? PRIVACY_MASK : cell}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          {tableData.truncated && (
            <p className="px-1.5 py-1 text-caption text-ink-muted">Showing the first 100 rows.</p>
          )}
        </div>
      )}
    </div>
  );
}
