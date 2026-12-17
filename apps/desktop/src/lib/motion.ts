/**
 * Centralized motion curves, springs, and durations aligned with `tokens.css`.
 */

export const EASE_OUT_EXPO = [0.16, 1, 0.3, 1] as const;
export const EASE_IN_EXPO = [0.7, 0, 0.84, 0] as const;

export const SPRING_PANEL = {
  type: "spring",
  stiffness: 420,
  damping: 36,
  mass: 0.8,
} as const;

export const SPRING_TOAST = {
  type: "spring",
  stiffness: 460,
  damping: 34,
  mass: 0.75,
} as const;

export const DURATION_FAST = 0.14;
export const DURATION_BASE = 0.2;
export const DURATION_CURTAIN = 0.24;
