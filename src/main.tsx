import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { savePrerendered } from './lib/prerendered';
import { currentRoute } from './lib/router';
import { preloadPage } from './pages/split';
import './styles.css';

const root = document.getElementById('root')!;
savePrerendered(root);

const start = () =>
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );

// The ready-made page stays up until this page's own code is here. If that fails, start anyway.
preloadPage(currentRoute().segments).then(start, start);

// Offline reading: cache pages and topics as they are opened. Production builds only.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => {
      /* offline support is a bonus; the site works without it */
    });
  });
}
