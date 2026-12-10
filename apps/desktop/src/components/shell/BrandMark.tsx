import type { SVGProps } from "react";
import { cn } from "@/lib/cn";

export interface BrandMarkProps extends SVGProps<SVGSVGElement> {
  size?: number;
}

/**
 * Razor-sharp geometric Finnca monogram pairing a tilted neutral silver `F`
 * with a cyan-green verification checkmark rendered strictly via CSS tokens.
 */
export function BrandMark({ size = 18, className, ...props }: BrandMarkProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={cn("shrink-0", className)}
      {...props}
    >
      <g transform="rotate(45 12 12)">
        <path
          d="M6.4 14.8V5.8C6.4 5.15 6.95 4.6 7.6 4.6H14.5M6.4 9.7H12"
          className="text-ink-secondary"
          stroke="currentColor"
          strokeWidth="2.6"
          strokeLinecap="butt"
          strokeLinejoin="round"
        />
        <path
          d="M9.6 17.5H16C16.65 17.5 17.2 16.95 17.2 16.3V6.6"
          className="text-accent"
          stroke="currentColor"
          strokeWidth="2.6"
          strokeLinecap="butt"
          strokeLinejoin="round"
        />
      </g>
    </svg>
  );
}
