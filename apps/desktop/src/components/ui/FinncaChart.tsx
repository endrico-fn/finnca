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
import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/cn";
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
  const userAgent = typeof navigator !== "undefined" ? navigator.userAgent : "";
  const isJsdom = /jsdom/i.test(userAgent);
  const protoGetContext = HTMLCanvasElement.prototype.getContext as unknown as {
    mock?: unknown;
  };
  if (isJsdom && !protoGetContext.mock) {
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
  const [canvasSupported, setCanvasSupported] = useState<boolean>(() => isCanvas2dAvailable());

  useEffect(() => {
    const container = containerRef.current;
    if (!container || loading || empty || !canvasSupported) {
      if (chartRef.current && (empty || !canvasSupported)) {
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
        role="img"
        aria-label={ariaLabel}
        data-testid={testId}
        style={{ height: heightStyle }}
        className={cn(
          "flex w-full items-center justify-center rounded-xs border border-hairline bg-canvas/50 font-mono text-[11px] text-ink-muted",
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
        role="img"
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
      ref={containerRef}
      role="img"
      aria-label={ariaLabel}
      data-testid={testId}
      data-chart-fallback={canvasSupported ? undefined : "true"}
      style={{ height: heightStyle }}
      className={cn("relative w-full overflow-hidden", className)}
    >
      {!canvasSupported && (
        <div className="flex h-full w-full items-center justify-center rounded-xs border border-hairline bg-canvas/40 px-4 text-center font-mono text-[11px] text-ink-muted">
          {ariaLabel}
        </div>
      )}
    </div>
  );
}
