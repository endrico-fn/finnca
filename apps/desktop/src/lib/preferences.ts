import type { AnimationLevel, UiDensity } from "@/lib/bindings";

export function applyMotionPreference(level: AnimationLevel): void {
  if (typeof document === "undefined") {
    return;
  }
  if (level === "Reduced") {
    document.documentElement.dataset.motion = "reduced";
  } else {
    document.documentElement.removeAttribute("data-motion");
  }
}

export function applyDensityPreference(density: UiDensity): void {
  if (typeof document === "undefined") {
    return;
  }
  if (density === "Comfortable") {
    document.documentElement.dataset.density = "comfortable";
  } else {
    document.documentElement.removeAttribute("data-density");
  }
}
