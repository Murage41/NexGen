import React from 'react';
import ReactDOM from 'react-dom/client';
import { HashRouter } from 'react-router-dom';
import App from './App';
import StationGate from './components/StationGate';
import './index.css';

// Built screens only: keep them on the PC so the installed window always opens.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => { /* Still works as a page. */ });
  });
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <StationGate>
      <HashRouter>
        <App />
      </HashRouter>
    </StationGate>
  </React.StrictMode>
);
