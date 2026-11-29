import './ui/theme.css.js';
import './ui/kit.css.js';
import './app/app.css.js';
import { StrictMode } from '@ledger/view';
import { createRoot } from '@ledger/view';
import { Root } from './app/Root.tsx';
import { adoptTokenFromAddress, DRY } from './data/api.ts';

adoptTokenFromAddress();

// A page left open while a new build went up can fail to load an area it hadn't opened yet. The page then
// loads the new build, once, instead of an area that never appears.
window.addEventListener('ledger:preloadError', (event) => {
  const key = 'ledger.reloadedAt';
  let last = 0;
  try { last = Number(sessionStorage.getItem(key)) || 0; } catch { /* no storage: reload anyway */ }
  if (Date.now() - last < 30_000) return;
  event.preventDefault();
  try { sessionStorage.setItem(key, String(Date.now())); } catch { /* as above */ }
  window.location.reload();
});

// Installed on the Home Screen, the app opens without the server: its files come from the offline worker.
if ('serviceWorker' in navigator && window.isSecureContext && !DRY) {
  window.addEventListener('load', () => { void navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => undefined); });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);
