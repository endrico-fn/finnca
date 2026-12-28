import { getCurrentWindow } from "@tauri-apps/api/window";
import { Copy, Minus, Square, X } from "lucide-react";
import { useEffect, useState } from "react";
import { cn } from "@/lib/cn";
import { isTauriRuntime } from "./titlebar";

export interface WindowControlsProps {
  className?: string;
}

export function WindowControls({ className }: WindowControlsProps) {
  const [isMaximized, setIsMaximized] = useState(false);

  useEffect(() => {
    if (!isTauriRuntime()) {
      return;
    }

    let active = true;
    let unlistenResize: (() => void) | undefined;

    let currentWindow: ReturnType<typeof getCurrentWindow> | null = null;
    try {
      currentWindow = getCurrentWindow();
    } catch {
      return;
    }

    const syncMaximizedState = async () => {
      try {
        const maximized = await currentWindow.isMaximized();
        if (active) {
          setIsMaximized(maximized);
        }
      } catch {}
    };

    const bindResize = async () => {
      try {
        const unlisten = await currentWindow.onResized(() => {
          void syncMaximizedState();
        });
        if (!active) {
          unlisten();
          return;
        }
        unlistenResize = unlisten;
      } catch {}
    };

    void syncMaximizedState();
    void bindResize();

    return () => {
      active = false;
      unlistenResize?.();
    };
  }, []);

  const handleMinimize = async () => {
    try {
      await getCurrentWindow().minimize();
    } catch {}
  };

  const handleToggleMaximize = async () => {
    try {
      const currentWindow = getCurrentWindow();
      await currentWindow.toggleMaximize();
      setIsMaximized(await currentWindow.isMaximized());
    } catch {}
  };

  const handleClose = async () => {
    try {
      await getCurrentWindow().close();
    } catch {}
  };

  const controlButtonClass =
    "inline-flex h-7 w-7 items-center justify-center rounded-xs text-ink-muted transition-colors duration-fast hover:bg-hover hover:text-ink cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent";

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
        className="inline-flex h-7 w-7 items-center justify-center rounded-xs text-ink-muted transition-colors duration-fast hover:bg-negative-subtle hover:text-negative cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
      >
        <X aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={1.5} />
      </button>
    </div>
  );
}
