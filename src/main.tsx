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
  // The files of the first page arrive before the worker is there to keep them, and a new version may already have taken
  // over the older cache when the page loads more. So what the page loaded until now is asked for once more, mostly from
  // the browser's own cache.
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    const now = performance.now();
    new PerformanceObserver((list) => {
      for (const { name, startTime } of list.getEntries()) {
        if (startTime < now && name.startsWith(`${location.origin}/`)) fetch(name).catch(() => {});
      }
    }).observe({ type: 'resource', buffered: true });
  });
  window.addEventListener('load', () => {
    navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => {
      /* offline support is a bonus; the site works without it */
    });
  });
}
