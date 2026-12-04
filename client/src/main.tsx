import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { installGlobalFetchGuard } from './guard';
import { registerPayloadGuardServiceWorker } from './offline';
import './index.css';

installGlobalFetchGuard();
void registerPayloadGuardServiceWorker();

const rootEl = document.getElementById('root');
if (!rootEl) {
  throw new Error('Root element #root not found');
}

createRoot(rootEl).render(
  <StrictMode>
    <App />
  </StrictMode>
);
