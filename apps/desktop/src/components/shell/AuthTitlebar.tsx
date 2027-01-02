import { Status, type StatusTone } from "@/components/ui";
import { BrandMark } from "./BrandMark";
import { handleTitlebarDoubleClick } from "./titlebar";
import { WindowControls } from "./WindowControls";

export interface AuthTitlebarProps {
  statusLabel: string;
  statusTone?: StatusTone;
  statusPulse?: boolean;
}

export function AuthTitlebar({
  statusLabel,
  statusTone = "neutral",
  statusPulse = false,
}: AuthTitlebarProps) {
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: native window titlebar double-click toggles maximize; keyboard users use the window controls.
    <header
      data-tauri-drag-region
      onDoubleClick={handleTitlebarDoubleClick}
      className="flex h-[var(--spacing-topbar)] shrink-0 items-center justify-between border-b border-hairline bg-surface px-2.5 select-none"
    >
      <div data-tauri-drag-region className="flex items-center gap-2 pl-0.5">
        <BrandMark size={16} />
        <span className="text-xs font-semibold tracking-tight text-ink">Finnca</span>
        <span aria-hidden="true" className="h-3.5 w-px bg-hairline-strong" />
        <Status tone={statusTone} label={statusLabel} pulse={statusPulse} />
      </div>

      <WindowControls />
    </header>
  );
}
