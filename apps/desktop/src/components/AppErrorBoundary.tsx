import { Component, type ErrorInfo, type ReactNode } from "react";
import { bridge } from "../bridge";
import { loadUiLanguage, translateKey } from "../i18n/core";
import { extractJsErrorLocation } from "../utils/errorLog";

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  errorMessage: string;
}

export class AppErrorBoundary extends Component<Props, State> {
  state: State = {
    hasError: false,
    errorMessage: "",
  };

  static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      errorMessage: error?.message || "Unexpected rendering error",
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    const loc =
      extractJsErrorLocation(error?.stack) ||
      extractJsErrorLocation(info?.componentStack);
    void bridge.recordFrontendError({
      errorClass: "bug",
      component: "react_boundary",
      errorCode: error?.name || "RENDER_ERROR",
      message: error?.message || String(error),
      location: loc,
    });
  }

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }
    const lang = loadUiLanguage();
    return (
      <div
        className="flex min-h-screen items-center justify-center p-6"
        style={{
          background: "var(--bg-app, #f8fafc)",
          color: "var(--text-primary, #0f172a)",
        }}
      >
        <div
          className="w-full max-w-md space-y-3 rounded-2xl p-5 shadow-lg"
          style={{
            background: "var(--bg-surface, #ffffff)",
            border: "1px solid var(--border-subtle, #e2e8f0)",
          }}
        >
          <h2 className="text-[16px] font-semibold">
            {translateKey(lang, "errorBoundaryTitle")}
          </h2>
          <p className="text-[13px] leading-relaxed" style={{ color: "var(--text-secondary, #475569)" }}>
            {translateKey(lang, "errorBoundaryDesc")}
          </p>
          <div
            className="rounded-lg px-3 py-2 font-mono text-[11.5px] break-words"
            style={{
              background: "var(--bg-sidebar, #f1f5f9)",
              color: "var(--text-secondary, #475569)",
            }}
          >
            {this.state.errorMessage}
          </div>
          <div className="flex justify-end pt-1">
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="rounded-xl px-4 py-2 text-[13.5px] font-semibold"
              style={{
                background: "var(--accent, #2563eb)",
                color: "var(--text-on-accent, #ffffff)",
              }}
            >
              {translateKey(lang, "errorBoundaryReloadBtn")}
            </button>
          </div>
        </div>
      </div>
    );
  }
}
