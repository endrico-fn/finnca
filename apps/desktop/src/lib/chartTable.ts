import type { FinncaChartOption } from "@/components/ui/FinncaChart";

export interface ChartTableData {
  columns: string[];
  rows: string[][];
  truncated: boolean;
}

const MAX_TABLE_ROWS = 100;

type JsonRecord = Record<string, unknown>;

function asRecord(value: unknown): JsonRecord | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as JsonRecord)
    : null;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function firstAxis(value: unknown): JsonRecord | null {
  const direct = asRecord(value);
  if (direct) {
    return direct;
  }
  for (const item of asArray(value)) {
    const record = asRecord(item);
    if (record) {
      return record;
    }
  }
  return null;
}

function axisCategories(axis: JsonRecord | null): string[] {
  return asArray(axis?.data).map((item) => String(item));
}

function formatCell(value: unknown): string {
  if (typeof value === "number") {
    return Number.isFinite(value)
      ? value.toLocaleString("en-US", { maximumFractionDigits: 4 })
      : "—";
  }
  if (typeof value === "string") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(formatCell).join(" / ");
  }
  const record = asRecord(value);
  if (record) {
    if ("value" in record) {
      return formatCell(record.value);
    }
    if ("name" in record) {
      return String(record.name);
    }
  }
  return "—";
}

function seriesName(series: JsonRecord, index: number): string {
  const name = series.name;
  return typeof name === "string" && name.trim() ? name : `Series ${index + 1}`;
}

function capRows(rows: string[][]): { rows: string[][]; truncated: boolean } {
  return rows.length <= MAX_TABLE_ROWS
    ? { rows, truncated: false }
    : { rows: rows.slice(0, MAX_TABLE_ROWS), truncated: true };
}

/**
 * Derives a compact, screen-reader-friendly data table from the common ECharts
 * option shapes used by Finnca (category/value series, heatmaps, treemaps).
 * Returns null when the option exposes no tabular data.
 */
export function buildChartTable(option: FinncaChartOption): ChartTableData | null {
  const root = option as unknown as JsonRecord;
  const xCategories = axisCategories(firstAxis(root.xAxis));
  const yCategories = axisCategories(firstAxis(root.yAxis));
  const seriesList = asArray(root.series)
    .map(asRecord)
    .filter((series): series is JsonRecord => series !== null);

  if (seriesList.length === 0) {
    return null;
  }

  const names = seriesList.map(seriesName);
  const firstData = asArray(seriesList[0]?.data);

  const categoryAxis = xCategories.length > 0 ? xCategories : yCategories;
  const allPrimitiveSeries = seriesList.every((series) =>
    asArray(series.data).every(
      (item) =>
        typeof item === "number" ||
        typeof item === "string" ||
        (asRecord(item) !== null && "value" in (asRecord(item) as JsonRecord)),
    ),
  );
  if (
    categoryAxis.length > 0 &&
    allPrimitiveSeries &&
    seriesList.every((series) => asArray(series.data).length === categoryAxis.length)
  ) {
    const rows = categoryAxis.map((category, index) => [
      category,
      ...seriesList.map((series) => formatCell(asArray(series.data)[index])),
    ]);
    return { columns: ["Category", ...names], ...capRows(rows) };
  }

  // Heatmap-style triples [x, y, value].
  if (firstData.length > 0 && firstData.every((item) => Array.isArray(item) && item.length >= 3)) {
    const rows = firstData.map((item) => {
      const triple = item as unknown[];
      return [formatCell(triple[0]), formatCell(triple[1]), formatCell(triple[2])];
    });
    return { columns: ["X", "Y", "Value"], ...capRows(rows) };
  }

  // Named items (treemap/pie) or a single unnamed series.
  if (firstData.some((item) => asRecord(item) !== null)) {
    const rows = firstData.map((item) => {
      const record = asRecord(item);
      return [formatCell(record?.name ?? item), formatCell(record?.value ?? item)];
    });
    return { columns: [names[0] ?? "Item", "Value"], ...capRows(rows) };
  }

  return null;
}
