import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import { App } from './App';
import { AuthProvider } from './auth';
import { ToastProvider } from './ui/Toast';

try {
  const t = window.localStorage.getItem('coopasaportes.theme'); // preferencia de UI, no dato de negocio
  if (t === 'dark' || t === 'light') document.documentElement.dataset.theme = t;
} catch { /* sin almacenamiento */ }

createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <ToastProvider>
      <AuthProvider>
        <App />
      </AuthProvider>
    </ToastProvider>
  </StrictMode>,
);
