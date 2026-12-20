import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import AiProviderPicker from './components/AiProviderPicker.tsx';
import { useLang } from './lib/i18n';
import './index.css';

/** Re-renders the whole app when the language changes in Administración. */
function Root() {
  useLang();
  return (
    <>
      <App />
      <AiProviderPicker />
    </>
  );
}

createRoot(document.getElementById('root')!).render(<Root />);

// Offline: the service worker keeps the app itself available without a
// connection (production builds only; in development Vite serves the files).
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('/sw.js')
      .catch((err) => console.warn('[sw] registro fallido', err));
  });
}
