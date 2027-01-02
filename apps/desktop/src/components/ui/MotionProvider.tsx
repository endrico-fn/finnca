import { domMax, LazyMotion, MotionConfig } from "motion/react";
import type { ReactNode } from "react";
import { useUiStore } from "@/stores/uiStore";

export interface MotionProviderProps {
  children: ReactNode;
}

export function MotionProvider({ children }: MotionProviderProps) {
  const animationLevel = useUiStore((state) => state.animationLevel);

  return (
    <LazyMotion features={domMax}>
      <MotionConfig reducedMotion={animationLevel === "Reduced" ? "always" : "user"}>
        {children}
      </MotionConfig>
    </LazyMotion>
  );
}
