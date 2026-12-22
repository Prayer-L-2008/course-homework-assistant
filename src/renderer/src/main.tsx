import { Component } from 'react';
import type { ErrorInfo, ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './styles.css';

interface ErrorBoundaryState {
  error: Error | null;
}

class ErrorBoundary extends Component<{ children: ReactNode }, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('界面渲染出错', error, info);
  }

  render(): ReactNode {
    if (this.state.error) {
      return (
        <div className="splash">
          <div className="splash-mark error">!</div>
          <div className="splash-title">界面遇到了一点问题</div>
          <p className="fatal-message">{this.state.error.message}</p>
          <button type="button" className="btn primary" onClick={() => window.location.reload()}>
            重新加载应用
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

const container = document.getElementById('root');
if (!container) throw new Error('未找到根节点 #root');

createRoot(container).render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>
);
