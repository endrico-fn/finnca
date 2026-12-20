export const EASE_OUT_EXPO = [0.16, 1, 0.3, 1] as const;
export const EASE_SMOOTH = [0.22, 1, 0.36, 1] as const;
export const EASE_IN_EXPO = [0.4, 0, 1, 1] as const;

export const SPRING_PANEL = {
  type: "spring",
  stiffness: 320,
  damping: 34,
  mass: 0.9,
} as const;

export const SPRING_TOAST = {
  type: "spring",
  stiffness: 400,
  damping: 34,
  mass: 0.8,
} as const;

export const DURATION_FAST = 0.16;
export const DURATION_BASE = 0.22;
export const DURATION_CURTAIN = 0.24;
