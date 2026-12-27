import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { CURRENT_TERMS_VERSION } from './constants/storage';
import { getTermsAcceptedVersionNative, initSidecarToken } from './services/api';
import { usePlayerStore } from './store/playerStore';
import './styles/winui3.css';

// Warm native sidecar token and terms state in parallel without blocking first React paint
void initSidecarToken();
void getTermsAcceptedVersionNative().then((nativeTermsVer) => {
  if (nativeTermsVer === CURRENT_TERMS_VERSION) {
    usePlayerStore.setState({ termsAccepted: true, termsModalOpen: false });
  }
});

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
