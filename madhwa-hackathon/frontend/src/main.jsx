import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'

// Clean up any stale PWA service workers from development mode to prevent reload loops.
// Keep the push-notification worker: unregistering it drops its push subscription,
// which forces a brand-new FCM token on every page load.
const FCM_SW_SCOPE_PATH = '/firebase-cloud-messaging-push-scope';
if (import.meta.env.DEV && 'serviceWorker' in navigator) {
  navigator.serviceWorker.getRegistrations().then((registrations) => {
    for (const registration of registrations) {
      if (new URL(registration.scope).pathname.startsWith(FCM_SW_SCOPE_PATH)) continue;
      registration.unregister();
    }
  });
}

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
