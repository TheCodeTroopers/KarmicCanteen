import { StrictMode, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'

// Loading fallback component
const LoadingFallback = () => (
  <div style={{
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: '100vh',
    background: 'linear-gradient(135deg, #ffffff 0%, #f9fafb 100%)'
  }}>
    <div style={{
      textAlign: 'center',
      color: '#4a5568'
    }}>
      <div style={{
        width: '60px',
        height: '60px',
        border: '3px solid rgba(0, 0, 0, 0.1)',
        borderTopColor: '#0066cc',
        borderRadius: '50%',
        animation: 'spin 1s linear infinite',
        margin: '0 auto 16px'
      }}></div>
      <p>Loading...</p>
    </div>
  </div>
);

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
    <Suspense fallback={<LoadingFallback />}>
      <App />
    </Suspense>
  </StrictMode>,
)
