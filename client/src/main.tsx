import { Component, StrictMode, type ErrorInfo, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './index.css';

class AppErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[AICliStudio] UI Error:', error, info);
  }

  render() {
    if (this.state.error) {
      return (
        <div className="modal-backdrop" style={{ position: 'fixed', inset: 0 }}>
          <div className="modal-card" style={{ maxWidth: 560 }}>
            <h3 className="modal-title" style={{ color: '#fca5a5' }}>
              Lỗi giao diện (UI Runtime Error)
            </h3>
            <pre
              style={{
                margin: 0,
                padding: 10,
                borderRadius: 6,
                background: 'var(--bg-canvas)',
                border: '1px solid rgba(239,68,68,0.35)',
                color: '#fca5a5',
                fontSize: 12,
                fontFamily: 'var(--font-mono)',
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-word',
              }}
            >
              {this.state.error.message}
            </pre>
            <div className="modal-actions">
              <button
                type="button"
                className="btn"
                onClick={() => this.setState({ error: null })}
              >
                Thử tiếp tục
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => window.location.reload()}
              >
                Tải lại trang
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
  </StrictMode>
);
