import React from "react";

interface ErrorBoundaryProps {
  children: React.ReactNode;
  scopeLabel?: string;
  resetKey?: string;
  onReset?: () => void;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, errorMessage: "" };
  }

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error instanceof Error ? error.message : String(error),
    };
  }

  override componentDidUpdate(prevProps: ErrorBoundaryProps): void {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, errorMessage: "" });
    }
  }

  override componentDidCatch(error: unknown): void {
    // Keep error local to boundary so the whole panel frame never white-screens.
    if (typeof console !== "undefined" && typeof console.error === "function") {
      console.error(`[HotspotStudio:${this.props.scopeLabel ?? "root"}]`, error);
    }
  }

  private handleReset = (): void => {
    this.setState({ hasError: false, errorMessage: "" });
    this.props.onReset?.();
  };

  override render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }
    return (
      <div className="card error-boundary-card" role="alert">
        <div className="card-title">
          <span>⚠️ {this.props.scopeLabel ?? "工作台视图"}渲染异常</span>
          <button className="btn primary" onClick={this.handleReset}>
            恢复此视图
          </button>
        </div>
        <div className="muted" style={{ marginBottom: 8 }}>
          已隔离局部异常，您的当前 Tab 与未保存草稿不会丢失。
        </div>
        <pre className="md-view">{this.state.errorMessage || "未知渲染错误"}</pre>
      </div>
    );
  }
}
