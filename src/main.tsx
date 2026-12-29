import React from 'react';
import ReactDOM from 'react-dom/client';
import './styles/app.css';
import { App } from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
import { ToastWindowApp } from './components/ToastWindowApp';

const isToastWindow =
  typeof window !== 'undefined' &&
  new URLSearchParams(window.location.search).get('window') === 'toast';

if (isToastWindow) {
  document.documentElement.classList.add('toast-window-mode');
  document.body.classList.add('toast-window-mode');
}

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <ErrorBoundary>{isToastWindow ? <ToastWindowApp /> : <App />}</ErrorBoundary>
  </React.StrictMode>
);
