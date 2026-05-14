import { Component, type ErrorInfo, type ReactNode } from "react";

interface ErrorBoundaryProps {
  /** Short label rendered in the fallback (e.g. panel name). */
  label: string;
  children: ReactNode;
}

interface ErrorBoundaryState {
  error: Error | null;
}

/**
 * Renders a calm fallback when a child throws so one broken panel
 * never takes down the whole home page. The fallback never echoes
 * untrusted data — only the error's name + message.
 */
export class ErrorBoundary extends Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    // Personal data never lands in the browser console; only the
    // shape of the failure. Mirrors backend logging policy.
    // eslint-disable-next-line no-console
    console.error(`[${this.props.label}] render error`, {
      name: error.name,
      message: error.message,
      stack: info.componentStack ?? null,
    });
  }

  render(): ReactNode {
    if (this.state.error) {
      return (
        <section className="panel" role="alert">
          <header className="panel-head">
            <h2>{this.props.label}</h2>
            <p className="panel-sub error">
              This panel failed to render. The rest of the page is
              unaffected. {this.state.error.name}: {this.state.error.message}
            </p>
          </header>
        </section>
      );
    }
    return this.props.children;
  }
}
