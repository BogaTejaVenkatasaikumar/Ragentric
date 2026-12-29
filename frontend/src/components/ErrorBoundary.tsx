import React from 'react';
import { AlertCircle, RefreshCw, Home } from 'lucide-react';

interface State {
  hasError: boolean;
  errorMessage: string;
}

export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  state: State = { hasError: false, errorMessage: '' };

  static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      errorMessage: error?.message || 'An unexpected rendering error occurred.',
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('[Ragentric ErrorBoundary]', error, info.componentStack);
  }

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="min-h-screen bg-[#F5F5F8] text-[#15112B] flex items-center justify-center p-6 font-sans">
        <div className="max-w-md w-full rounded-3xl bg-white border border-[#E3E4EA] p-8 shadow-sm text-center space-y-5">
          <div className="w-14 h-14 rounded-2xl bg-[#FFF6F3] border border-[#F6CFC3] flex items-center justify-center mx-auto">
            <AlertCircle className="w-7 h-7 text-[#FF6B4A]" />
          </div>
          <div className="space-y-2">
            <h1 className="text-xl font-bold font-heading text-[#15112B]">Something went wrong</h1>
            <p className="text-xs text-[#5B586F] leading-relaxed">
              {this.state.errorMessage}
            </p>
          </div>
          <div className="flex items-center justify-center gap-3 pt-2">
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-[#15112B] text-white text-xs font-semibold hover:bg-[#2D2750] transition cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Reload Page
            </button>
            <a
              href="/dashboard"
              className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl border border-[#E3E4EA] bg-white text-[#15112B] text-xs font-semibold hover:bg-[#F5F5F8] transition"
            >
              <Home className="w-3.5 h-3.5" />
              Dashboard
            </a>
          </div>
        </div>
      </div>
    );
  }
}
