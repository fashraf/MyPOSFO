import { StrictMode } from 'react';
import { installActivityWatchers } from '@/lib/appActivity';
import { createRoot } from 'react-dom/client';
import { installKeyboardAware } from './lib/keyboardAware';
import { lockViewport } from '@/lib/lockViewport';
import { reloadForNewVersion } from '@/lib/lazyPage';
import { applyLiteMode } from '@/lib/liteMode';

/* Self-hosted fonts. Nothing is fetched from a CDN, so the app looks right
   offline, on a LAN-only Sunmi terminal, and behind a corporate firewall. */
import '@fontsource-variable/inter';
import '@fontsource/ibm-plex-sans-arabic/400.css';
import '@fontsource/ibm-plex-sans-arabic/500.css';
import '@fontsource/ibm-plex-sans-arabic/600.css';
import '@fontsource/ibm-plex-sans-arabic/700.css';
import '@fontsource/jetbrains-mono/400.css';
import '@fontsource/jetbrains-mono/500.css';

import App from './App';
import './styles/index.css';
import { setupServiceWorker } from './lib/pwa';

const container = document.getElementById('root');

if (!container) {
  throw new Error('Root element #root is missing from index.html.');
}

lockViewport();

/* A preloaded file of an older deploy is gone: load the new version once (see lazyPage). */
window.addEventListener('vite:preloadError', (event) => {
  if (reloadForNewVersion()) event.preventDefault();
});

applyLiteMode();

/* The device's activity log (errors, offline/online); shown at /activity in the Nazad POS app. */
installActivityWatchers();

installKeyboardAware();
createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

setupServiceWorker();
