import { AlertTriangle } from "lucide-react";
import { Component, type ErrorInfo, type ReactNode } from "react";
import { Button } from "@/components/ui";

export interface ErrorBoundaryProps {
  children: ReactNode;
  fallbackTitle?: string;
  onReset?: () => void;
}

interface ErrorBoundaryState {
  error: Error | null;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error("Unhandled UI error", error, info.componentStack);
  }

  private readonly handleReset = (): void => {
    this.setState({ error: null });
    this.props.onReset?.();
  };

  render(): ReactNode {
    const { error } = this.state;
    if (!error) {
      return this.props.children;
    }

    return (
      <div role="alert" className="flex h-full min-h-0 flex-col items-center justify-center p-8">
        <div className="w-full max-w-md rounded-xs border border-negative-border bg-negative-subtle p-5 text-left">
          <div className="flex items-center gap-2 text-negative">
            <AlertTriangle aria-hidden="true" className="h-4 w-4 shrink-0" />
            <h2 className="text-sm font-semibold">
              {this.props.fallbackTitle ?? "Something went wrong"}
            </h2>
          </div>
          <p className="mt-2 font-mono text-label leading-relaxed text-ink-secondary">
            {error.message}
          </p>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="mt-4"
            onClick={this.handleReset}
          >
            Try again
          </Button>
        </div>
      </div>
    );
  }
}
