import { getCurrentWindow } from "@tauri-apps/api/window";
import { Copy, Minus, Square, X } from "lucide-react";
import { useEffect, useState } from "react";
import { cn } from "@/lib/cn";

export interface WindowControlsProps {
  className?: string;
}

/**
 * Native frameless window controls (`Minimize`, `Toggle Maximize`, `Close`)
 * safely wrapped for non-Tauri browser and unit-test environments.
 */
export function WindowControls({ className }: WindowControlsProps) {
  const [isMaximized, setIsMaximized] = useState(false);

  useEffect(() => {
    let active = true;
    const syncMaximizedState = async () => {
      try {
        const maximized = await getCurrentWindow().isMaximized();
        if (active) {
          setIsMaximized(maximized);
        }
      } catch {
        // Non-Tauri environment: leave default restore/maximize icon state.
      }
    };
    void syncMaximizedState();
    return () => {
      active = false;
    };
  }, []);

  const handleMinimize = async () => {
    try {
      await getCurrentWindow().minimize();
    } catch {
      // Safe no-op outside Tauri host.
    }
  };

  const handleToggleMaximize = async () => {
    try {
      const currentWindow = getCurrentWindow();
      await currentWindow.toggleMaximize();
      setIsMaximized(await currentWindow.isMaximized());
    } catch {
      // Safe no-op outside Tauri host.
    }
  };

  const handleClose = async () => {
    try {
      await getCurrentWindow().close();
    } catch {
      // Safe no-op outside Tauri host.
    }
  };

  const controlButtonClass =
    "inline-flex h-7 w-7 items-center justify-center rounded-xs text-ink-muted transition-colors duration-100 hover:bg-hover hover:text-ink cursor-pointer";

  return (
    <div className={cn("flex items-center gap-0.5", className)}>
      <button
        type="button"
        aria-label="Minimize window"
        onClick={() => void handleMinimize()}
        className={controlButtonClass}
      >
        <Minus aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={1.5} />
      </button>
      <button
        type="button"
        aria-label={isMaximized ? "Restore window" : "Maximize window"}
        onClick={() => void handleToggleMaximize()}
        className={controlButtonClass}
      >
        {isMaximized ? (
          <Copy aria-hidden="true" className="h-3 w-3" strokeWidth={1.5} />
        ) : (
          <Square aria-hidden="true" className="h-3 w-3" strokeWidth={1.5} />
        )}
      </button>
      <button
        type="button"
        aria-label="Close window"
        onClick={() => void handleClose()}
        className="inline-flex h-7 w-7 items-center justify-center rounded-xs text-ink-muted transition-colors duration-100 hover:bg-negative-subtle hover:text-negative cursor-pointer"
      >
        <X aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={1.5} />
      </button>
    </div>
  );
}
