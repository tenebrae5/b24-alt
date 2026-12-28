import React from 'react';

interface State {
  error: Error | null;
}

export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  render() {
    if (this.state.error) {
      return (
        <div className="setup-page">
          <div className="setup-card">
            <h2 style={{ marginTop: 0 }}>Произошла ошибка интерфейса</h2>
            <div className="alert-error" style={{ fontFamily: 'monospace', whiteSpace: 'pre-wrap' }}>
              {this.state.error.message}
            </div>
            <div style={{ marginTop: 16, display: 'flex', gap: 10 }}>
              <button
                className="send-btn"
                onClick={() => {
                  this.setState({ error: null });
                  window.location.reload();
                }}
              >
                Перезагрузить
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
