"use client";

import { Component, type ErrorInfo, type ReactNode } from "react";

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
  componentStack: string;
  copied: boolean;
}

/**
 * Keeps a render error anywhere in the page from turning the whole window
 * white: the fallback names the error, shows the stack and offers a reload.
 * It sits outside the i18n provider (an error there must have a fallback too),
 * so its few labels are bilingual.
 */
export class RootErrorBoundary extends Component<Props, State> {
  state: State = { error: null, componentStack: "", copied: false };

  static getDerivedStateFromError(error: unknown): Partial<State> {
    return {
      error: error instanceof Error ? error : new Error(String(error)),
      copied: false,
    };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    this.setState({ componentStack: info.componentStack ?? "" });
    console.error("Pi Star failed to render:", error, info.componentStack);
  }

  private details(): string {
    const { error, componentStack } = this.state;
    return [
      error?.stack ?? error?.message ?? "Unknown render error",
      componentStack && `Component stack:${componentStack}`,
      `URL: ${window.location.href}`,
      `UA: ${navigator.userAgent}`,
    ].filter(Boolean).join("\n\n");
  }

  private copy = () => {
    void navigator.clipboard?.writeText(this.details()).then(
      () => this.setState({ copied: true }),
      () => {},
    );
  };

  render() {
    const { error, componentStack, copied } = this.state;
    if (!error) return this.props.children;
    return (
      <div
        data-pi-star-error="render"
        role="alert"
        style={{
          minHeight: "100vh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: 24,
          boxSizing: "border-box",
          background: "var(--bg, #fff)",
          color: "var(--text, #111)",
          fontFamily: "system-ui, sans-serif",
        }}
      >
        <div style={{ width: "min(760px, 100%)" }}>
          <h1 style={{ margin: "0 0 8px", fontSize: 18 }}>页面渲染出错 · Something went wrong</h1>
          <p style={{ margin: "0 0 12px", color: "var(--text-muted, #555)", fontSize: 13, lineHeight: 1.6 }}>
            重新加载通常可以恢复；如果反复出现，请复制下面的信息反馈。
            <br />
            Reloading usually recovers. If it keeps happening, copy the details below.
          </p>
          <pre
            style={{
              margin: "0 0 12px",
              padding: 12,
              maxHeight: "45vh",
              overflow: "auto",
              whiteSpace: "pre-wrap",
              overflowWrap: "anywhere",
              border: "1px solid var(--border, #ddd)",
              borderRadius: 8,
              background: "var(--bg-panel, #f7f7f7)",
              fontSize: 11,
              lineHeight: 1.5,
            }}
          >{error.stack ?? error.message}{componentStack && `\n\nComponent stack:${componentStack}`}</pre>
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <button
              type="button"
              onClick={() => window.location.reload()}
              style={{
                padding: "7px 16px",
                border: 0,
                borderRadius: 6,
                background: "var(--accent, #2563eb)",
                color: "var(--accent-contrast, #fff)",
                fontSize: 13,
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              重新加载 · Reload
            </button>
            <button
              type="button"
              onClick={this.copy}
              style={{
                padding: "7px 16px",
                border: "1px solid var(--border, #ddd)",
                borderRadius: 6,
                background: "none",
                color: "var(--text-muted, #555)",
                fontSize: 13,
                cursor: "pointer",
              }}
            >
              {copied ? "已复制 · Copied" : "复制错误信息 · Copy details"}
            </button>
          </div>
        </div>
      </div>
    );
  }
}
