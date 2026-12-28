import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FinncaChart, type FinncaChartOption } from "@/components/ui";
import {
  escapeChartHtml,
  formatCompactAxisMoney,
  getFinncaChartTheme,
  minorToAxisDisplay,
  withAlpha,
} from "@/lib/chartTheme";
import { PRIVACY_MASK } from "@/lib/money";
import { useUiStore } from "@/stores/uiStore";

const echartsMocks = vi.hoisted(() => {
  const setOption = vi.fn();
  const resize = vi.fn();
  const dispose = vi.fn();
  const init = vi.fn(() => ({
    setOption,
    resize,
    dispose,
  }));
  return { setOption, resize, dispose, init };
});

vi.mock("echarts/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("echarts/core")>();
  return {
    ...actual,
    init: echartsMocks.init,
  };
});

const SAMPLE_OPTION: FinncaChartOption = {
  xAxis: { type: "category", data: ["2026-01", "2026-02"] },
  yAxis: { type: "value" },
  series: [{ type: "line", data: [100, 200] }],
};

describe("FinncaChart & chartTheme", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    echartsMocks.init.mockClear();
    echartsMocks.setOption.mockClear();
    echartsMocks.resize.mockClear();
    echartsMocks.dispose.mockClear();
  });

  it("computes_theme_tokens_alpha_axis_values_and_privacy_formatting", () => {
    const theme = getFinncaChartTheme();
    expect(theme.accent).toBe("#4ed9ac");
    expect(theme.surface).toBe("#101214");
    expect(withAlpha("#4ed9ac", 0.25)).toBe("rgba(78, 217, 172, 0.25)");
    expect(minorToAxisDisplay(125_050, 2)).toBe(1250.5);
    expect(minorToAxisDisplay(15_000_000, 0)).toBe(15_000_000);
    expect(formatCompactAxisMoney(1_500_000, "$", false)).toBe("$ 1.5M");
    expect(formatCompactAxisMoney(1_500_000, "$", true)).toBe("••••••");
    expect(escapeChartHtml('<script>"test"</script>')).toBe(
      "&lt;script&gt;&quot;test&quot;&lt;/script&gt;",
    );
  });

  it("renders_loading_empty_and_jsdom_fallback_states_cleanly", () => {
    const { rerender } = render(
      <FinncaChart option={SAMPLE_OPTION} ariaLabel="Net worth chart" loading />,
    );
    expect(screen.getByRole("status", { name: "Net worth chart" })).toHaveTextContent(
      "Loading chart telemetry...",
    );

    rerender(
      <FinncaChart
        option={SAMPLE_OPTION}
        ariaLabel="Net worth chart"
        empty
        emptyMessage="No points"
      />,
    );
    expect(screen.getByRole("status", { name: "Net worth chart" })).toHaveAttribute(
      "data-chart-empty",
      "true",
    );
    expect(screen.getByText("No points")).toBeInTheDocument();

    rerender(<FinncaChart option={SAMPLE_OPTION} ariaLabel="Net worth chart" />);
    expect(screen.getByRole("img", { name: "Net worth chart" })).toHaveAttribute(
      "data-chart-fallback",
      "true",
    );
  });

  it("initializes_resizes_and_disposes_echarts_instance_when_canvas_is_available", () => {
    let resizeCb: (() => void) | undefined;

    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
      {} as unknown as CanvasRenderingContext2D,
    );

    const originalResizeObserver = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class MockResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        resizeCb = () => cb([], this as unknown as ResizeObserver);
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    };

    try {
      const { unmount } = render(
        <FinncaChart option={SAMPLE_OPTION} ariaLabel="Interactive chart" />,
      );

      expect(echartsMocks.init).toHaveBeenCalledTimes(1);
      expect(echartsMocks.setOption).toHaveBeenCalledWith(SAMPLE_OPTION, {
        notMerge: true,
        lazyUpdate: false,
      });

      resizeCb?.();
      expect(echartsMocks.resize).toHaveBeenCalledTimes(1);

      unmount();
      expect(echartsMocks.dispose).toHaveBeenCalledTimes(1);
    } finally {
      globalThis.ResizeObserver = originalResizeObserver;
    }
  });

  it("disposes_and_reinitializes_when_loading_toggles_back_and_forth", () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
      {} as unknown as CanvasRenderingContext2D,
    );

    const { rerender } = render(
      <FinncaChart option={SAMPLE_OPTION} ariaLabel="Toggle chart" loading />,
    );

    rerender(<FinncaChart option={SAMPLE_OPTION} ariaLabel="Toggle chart" />);
    expect(echartsMocks.init).toHaveBeenCalledTimes(1);

    rerender(<FinncaChart option={SAMPLE_OPTION} ariaLabel="Toggle chart" loading />);
    expect(echartsMocks.dispose).toHaveBeenCalledTimes(1);

    rerender(<FinncaChart option={SAMPLE_OPTION} ariaLabel="Toggle chart" />);
    expect(echartsMocks.init).toHaveBeenCalledTimes(2);
  });

  it("exposes chart data as an accessible table", async () => {
    const user = userEvent.setup();
    render(<FinncaChart option={SAMPLE_OPTION} ariaLabel="Net worth chart" />);

    const toggle = screen.getByRole("button", { name: "Table" });
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    await user.click(toggle);

    expect(screen.getByRole("table", { name: "Net worth chart" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "Category" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "Series 1" })).toBeInTheDocument();
    expect(screen.getByRole("cell", { name: "2026-01" })).toBeInTheDocument();
    expect(screen.getByRole("cell", { name: "200" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Chart" }));
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("masks numeric table cells when privacyMode is active", async () => {
    const user = userEvent.setup();
    useUiStore.getState().setPrivacyMode(true);
    try {
      render(<FinncaChart option={SAMPLE_OPTION} ariaLabel="Private net worth chart" />);
      await user.click(screen.getByRole("button", { name: "Table" }));
      expect(screen.getByRole("cell", { name: "2026-01" })).toBeInTheDocument();
      expect(screen.queryByRole("cell", { name: "100" })).not.toBeInTheDocument();
      expect(screen.queryByRole("cell", { name: "200" })).not.toBeInTheDocument();
      expect(screen.getAllByRole("cell", { name: PRIVACY_MASK })).toHaveLength(2);
    } finally {
      useUiStore.getState().setPrivacyMode(false);
    }
  });
});
