import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false };

  static getDerivedStateFromError(): State {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Cutframe UI error:', error, info.componentStack);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen flex items-center justify-center bg-[#FAFAFB] dark:bg-[#08080A] px-6 text-center">
          <div className="max-w-md space-y-4">
            <h1 className="font-display text-2xl font-semibold text-zinc-950 dark:text-white">
              Something went wrong
            </h1>
            <p className="text-sm text-zinc-600 dark:text-zinc-400">
              An unexpected display error occurred. Reload the page to continue where you left off.
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="btn-orange-gradient rounded-xl px-5 py-2.5 text-sm font-semibold text-white"
            >
              Reload Cutframe
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
