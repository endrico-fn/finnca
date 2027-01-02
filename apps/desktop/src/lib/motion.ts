export const FINNCA_EASE_ENTER = [0.16, 1, 0.3, 1] as const;

export const FINNCA_EASE_MOVE = [0.22, 1, 0.36, 1] as const;

export const FINNCA_SPRING_INDICATOR = {
  type: "spring",
  stiffness: 520,
  damping: 38,
  mass: 0.8,
} as const;

export const FINNCA_PAGE_TRANSITION = {
  duration: 0.16,
  ease: FINNCA_EASE_ENTER,
} as const;
