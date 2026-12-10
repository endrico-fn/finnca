/**
 * Centered ECharts theme resolver reading live CSS custom properties from `tokens.css`
 * with jsdom-safe fallback literals matching the neutral-black + cyan-green palette.
 */

export interface FinncaChartTheme {
  canvas: string;
  surface: string;
  elevated: string;
  hover: string;
  hairline: string;
  hairlineStrong: string;
  ink: string;
  inkSecondary: string;
  inkMuted: string;
  inkSubtle: string;
  accent: string;
  positive: string;
  negative: string;
  warning: string;
  info: string;
  fontMono: string;
  fontSans: string;
}

const FALLBACK_CHART_THEME: FinncaChartTheme = {
  canvas: "#090a0b",
  surface: "#101214",
  elevated: "#16191d",
  hover: "#1c2026",
  hairline: "#1e2228",
  hairlineStrong: "#2e353e",
  ink: "#eef1f4",
  inkSecondary: "#a6b0bc",
  inkMuted: "#727c88",
  inkSubtle: "#4b535e",
  accent: "#4ed9ac",
  positive: "#4ed9ac",
  negative: "#e06c75",
  warning: "#e5b567",
  info: "#66b3ff",
  fontMono:
    '"JetBrains Mono Variable", "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
  fontSans:
    '"Inter Variable", "Inter", ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
};

const PRIVACY_MASK = "••••••";
const MAX_EXPONENT = 8;

function readCssToken(styles: CSSStyleDeclaration | null, name: string, fallback: string): string {
  if (!styles) {
    return fallback;
  }
  const value = styles.getPropertyValue(name).trim();
  return value.length > 0 ? value : fallback;
}

/**
 * Resolves ECharts palette and font tokens from `document.documentElement` CSS custom properties.
 */
export function getFinncaChartTheme(): FinncaChartTheme {
  const styles =
    typeof window !== "undefined" && typeof document !== "undefined"
      ? window.getComputedStyle(document.documentElement)
      : null;

  return {
    canvas: readCssToken(styles, "--color-canvas", FALLBACK_CHART_THEME.canvas),
    surface: readCssToken(styles, "--color-surface", FALLBACK_CHART_THEME.surface),
    elevated: readCssToken(styles, "--color-elevated", FALLBACK_CHART_THEME.elevated),
    hover: readCssToken(styles, "--color-hover", FALLBACK_CHART_THEME.hover),
    hairline: readCssToken(styles, "--color-hairline", FALLBACK_CHART_THEME.hairline),
    hairlineStrong: readCssToken(
      styles,
      "--color-hairline-strong",
      FALLBACK_CHART_THEME.hairlineStrong,
    ),
    ink: readCssToken(styles, "--color-ink", FALLBACK_CHART_THEME.ink),
    inkSecondary: readCssToken(styles, "--color-ink-secondary", FALLBACK_CHART_THEME.inkSecondary),
    inkMuted: readCssToken(styles, "--color-ink-muted", FALLBACK_CHART_THEME.inkMuted),
    inkSubtle: readCssToken(styles, "--color-ink-subtle", FALLBACK_CHART_THEME.inkSubtle),
    accent: readCssToken(styles, "--color-accent", FALLBACK_CHART_THEME.accent),
    positive: readCssToken(styles, "--color-positive", FALLBACK_CHART_THEME.positive),
    negative: readCssToken(styles, "--color-negative", FALLBACK_CHART_THEME.negative),
    warning: readCssToken(styles, "--color-warning", FALLBACK_CHART_THEME.warning),
    info: readCssToken(styles, "--color-info", FALLBACK_CHART_THEME.info),
    fontMono: readCssToken(styles, "--font-mono", FALLBACK_CHART_THEME.fontMono),
    fontSans: readCssToken(styles, "--font-sans", FALLBACK_CHART_THEME.fontSans),
  };
}

/**
 * Applies an opacity alpha channel (`0..1`) to a CSS `#rgb` / `#rrggbb` color token.
 */
export function withAlpha(hexColor: string, alpha: number): string {
  const clamped = Math.max(0, Math.min(1, alpha));
  const raw = hexColor.trim().replace(/^#/, "");

  if (/^[0-9a-fA-F]{3}$/.test(raw)) {
    const r = Number.parseInt((raw[0] ?? "0").repeat(2), 16);
    const g = Number.parseInt((raw[1] ?? "0").repeat(2), 16);
    const b = Number.parseInt((raw[2] ?? "0").repeat(2), 16);
    return `rgba(${r}, ${g}, ${b}, ${clamped})`;
  }

  if (/^[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(raw)) {
    const r = Number.parseInt(raw.slice(0, 2), 16);
    const g = Number.parseInt(raw.slice(2, 4), 16);
    const b = Number.parseInt(raw.slice(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${clamped})`;
  }

  return hexColor;
}

/**
 * Converts exact minor-unit integer values into major-unit float coordinates
 * strictly for visual chart axis plotting. Tooltips must always render exact
 * `formatMinorMoney` strings from original integer minor units.
 */
export function minorToAxisDisplay(minor: number, exponent: number): number {
  if (!Number.isFinite(minor)) {
    return 0;
  }
  const safeExp = Math.max(0, Math.min(MAX_EXPONENT, Math.trunc(exponent)));
  return minor / 10 ** safeExp;
}

/**
 * Formats chart Y-axis ticks concisely while respecting Privacy Mode.
 */
export function formatCompactAxisMoney(
  value: number,
  symbol: string,
  privacyMode: boolean,
): string {
  if (privacyMode) {
    return PRIVACY_MASK;
  }
  if (!Number.isFinite(value)) {
    return "0";
  }

  const abs = Math.abs(value);
  const sign = value < 0 ? "-" : "";
  const prefix = symbol.trim().length > 0 ? `${symbol.trim()} ` : "";

  if (abs >= 1_000_000_000) {
    return `${sign}${prefix}${(abs / 1_000_000_000).toFixed(1)}B`;
  }
  if (abs >= 1_000_000) {
    return `${sign}${prefix}${(abs / 1_000_000).toFixed(1)}M`;
  }
  if (abs >= 1_000) {
    return `${sign}${prefix}${(abs / 1_000).toFixed(1)}K`;
  }
  if (Number.isInteger(abs)) {
    return `${sign}${prefix}${abs}`;
  }
  return `${sign}${prefix}${abs.toFixed(2)}`;
}

/**
 * Escapes user-derived strings before embedding them into ECharts HTML tooltip strings.
 */
export function escapeChartHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/**
 * Shared neutral-black elevated tooltip styling aligned with `tokens.css`.
 */
export function buildChartTooltipStyle(theme: FinncaChartTheme) {
  return {
    backgroundColor: theme.elevated,
    borderColor: theme.hairlineStrong,
    borderWidth: 1,
    borderRadius: 4,
    padding: [8, 10] as [number, number],
    textStyle: {
      color: theme.ink,
      fontFamily: theme.fontMono,
      fontSize: 11,
    },
    extraCssText: "box-shadow: 0 8px 24px rgba(0, 0, 0, 0.55);",
  };
}

/**
 * Ordered categorical accent palette derived from `FinncaChartTheme`.
 */
export function getChartSeriesColors(theme: FinncaChartTheme): string[] {
  return [
    theme.accent,
    theme.info,
    theme.warning,
    theme.negative,
    theme.inkSecondary,
    theme.inkMuted,
  ];
}
