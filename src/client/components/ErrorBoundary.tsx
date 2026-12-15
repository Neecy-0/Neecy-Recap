import React from 'react';
import type { FirestoreErrorInfo } from '../lib/firebase.ts';

interface ErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
}

function tryParseFirestoreError(message: string): FirestoreErrorInfo | null {
  try {
    const parsed = JSON.parse(message) as Partial<FirestoreErrorInfo>;
    if (parsed && typeof parsed.error === 'string' && typeof parsed.operationType === 'string') {
      return parsed as FirestoreErrorInfo;
    }
  } catch {
    // Plain error message
  }
  return null;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, error };
  }

  override componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('Application ErrorBoundary caught error:', error, info);
  }

  override render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const rawMessage = this.state.error?.message || 'An unexpected error occurred.';
    const fsInfo = tryParseFirestoreError(rawMessage);

    return (
      <div className="min-h-screen bg-[#FCF1D0] dark:bg-[#121212] text-[#111111] dark:text-[#E1DCC9] flex items-center justify-center p-6">
        <div className="max-w-lg w-full bg-[#FFFFFF] dark:bg-[#1A1A18] border-[1.5px] border-[#111111] dark:border-[#E1DCC9] p-6 space-y-4">
          <h1 className="font-display text-lg font-bold text-[#111111] dark:text-[#E1DCC9]">
            Something went wrong
          </h1>
          <p className="text-xs text-[#5C5C58] dark:text-[#A1A19A] leading-relaxed">
            {fsInfo
              ? `Cloud sync operation (${fsInfo.operationType}${fsInfo.path ? ` on ${fsInfo.path}` : ''}) could not be completed: ${fsInfo.error}`
              : rawMessage}
          </p>
          <div className="flex items-center gap-3 pt-2">
            <button
              type="button"
              onClick={() => this.setState({ hasError: false, error: null })}
              className="px-4 py-2 text-xs font-semibold bg-[#FFE8A3] dark:bg-[#3D3519] border border-[#111111] dark:border-[#FFE8A3] text-[#111111] dark:text-[#FFE8A3] cursor-pointer"
            >
              Try Again
            </button>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-4 py-2 text-xs font-medium border border-[#DDDCD5] dark:border-[#333330] text-[#111111] dark:text-[#E1DCC9] cursor-pointer"
            >
              Reload App
            </button>
          </div>
        </div>
      </div>
    );
  }
}
