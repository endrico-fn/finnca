import type { KeyboardEvent } from "react";

export function findFirstNavIndex<T>(
  items: readonly T[],
  isDisabled?: (item: T) => boolean,
): number {
  if (!isDisabled) {
    return items.length > 0 ? 0 : -1;
  }
  return items.findIndex((item) => !isDisabled(item));
}

export function findLastNavIndex<T>(
  items: readonly T[],
  isDisabled?: (item: T) => boolean,
): number {
  if (!isDisabled) {
    return items.length - 1;
  }
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i];
    if (item !== undefined && !isDisabled(item)) {
      return i;
    }
  }
  return -1;
}

export function findNextNavIndex<T>(
  items: readonly T[],
  currentIndex: number,
  direction: 1 | -1,
  isDisabled?: (item: T) => boolean,
): number {
  if (items.length === 0) {
    return -1;
  }
  const start =
    currentIndex >= 0 && currentIndex < items.length ? currentIndex : direction === 1 ? -1 : 0;

  for (let step = 1; step <= items.length; step += 1) {
    const candidate = (start + direction * step + items.length) % items.length;
    const item = items[candidate];
    if (item !== undefined && !isDisabled?.(item)) {
      return candidate;
    }
  }
  return -1;
}

export function handleListNavigationKeyDown<T>(
  event: KeyboardEvent<HTMLElement>,
  options: {
    items: readonly T[];
    activeIndex: number;
    isDisabled?: (item: T) => boolean;
    onMove: (index: number) => void;
    onSelect: (item: T) => void;
    onClose: () => void;
    stopEscapePropagation?: boolean;
  },
): boolean {
  if (event.key === "Escape") {
    event.preventDefault();
    if (options.stopEscapePropagation) {
      event.stopPropagation();
    }
    options.onClose();
    return true;
  }

  if (options.items.length === 0) {
    return false;
  }

  switch (event.key) {
    case "ArrowDown":
      event.preventDefault();
      options.onMove(findNextNavIndex(options.items, options.activeIndex, 1, options.isDisabled));
      return true;
    case "ArrowUp":
      event.preventDefault();
      options.onMove(findNextNavIndex(options.items, options.activeIndex, -1, options.isDisabled));
      return true;
    case "Home":
      event.preventDefault();
      options.onMove(findFirstNavIndex(options.items, options.isDisabled));
      return true;
    case "End":
      event.preventDefault();
      options.onMove(findLastNavIndex(options.items, options.isDisabled));
      return true;
    case "Enter": {
      event.preventDefault();
      const item = options.activeIndex >= 0 ? options.items[options.activeIndex] : undefined;
      if (item !== undefined && !options.isDisabled?.(item)) {
        options.onSelect(item);
      }
      return true;
    }
    default:
      return false;
  }
}
