import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { initSidecarToken } from './services/api';
import './styles/winui3.css';

initSidecarToken().finally(() => {
  ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>
  );
});
