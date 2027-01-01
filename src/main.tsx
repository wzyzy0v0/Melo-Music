import React from 'react';
import ReactDOM from 'react-dom/client';
import { CURRENT_TERMS_VERSION } from './constants/storage';
import { getTermsAcceptedVersionNative, initSidecarToken } from './services/api';
import { usePlayerStore } from './store/playerStore';
import '@fontsource-variable/inter';
import '@fontsource-variable/noto-sans-sc';
import './styles/winui3.css';

const isTrayMenuView =
  typeof window !== 'undefined' &&
  ((window as unknown as { __MELO_VIEW__?: string }).__MELO_VIEW__ === 'tray-menu' ||
    new URLSearchParams(window.location.search).get('view') === 'tray-menu');

if (isTrayMenuView) {
  import('./components/TrayMenuApp').then(({ TrayMenuApp }) => {
    ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
      <React.StrictMode>
        <TrayMenuApp />
      </React.StrictMode>
    );
  });
} else {
  // Warm native sidecar token and terms state in parallel without blocking first React paint
  void initSidecarToken();
  void getTermsAcceptedVersionNative().then((nativeTermsVer) => {
    if (nativeTermsVer === CURRENT_TERMS_VERSION) {
      usePlayerStore.setState({ termsAccepted: true, termsModalOpen: false });
    }
  });

  import('./App').then(({ default: App }) => {
    ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
      <React.StrictMode>
        <App />
      </React.StrictMode>
    );
  });
}
