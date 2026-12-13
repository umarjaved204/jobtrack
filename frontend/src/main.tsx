import { StrictMode } from 'react';
import { createRoot, hydrateRoot } from 'react-dom/client';

// Self-hosted variable fonts (Fontsource). Each file is split by unicode-range,
// so browsers only download the subsets a page actually uses.
import '@fontsource-variable/fraunces/full.css'; // opsz + SOFT + WONK axes for display type
import '@fontsource-variable/fraunces/full-italic.css';
import '@fontsource-variable/instrument-sans/wdth.css'; // wght + wdth
import '@fontsource-variable/jetbrains-mono';

import { App } from '@/app/app';
import './styles/index.css';

const rootElement = document.getElementById('root');
if (!rootElement) throw new Error('Root element #root not found');

const app = (
  <StrictMode>
    <App />
  </StrictMode>
);

// `/` arrives with its HTML already there (scripts/prerender.mjs): React takes it over.
// Every other path, and the dev server, starts from an empty root.
if (window.location.pathname === '/' && rootElement.hasChildNodes()) {
  hydrateRoot(rootElement, app);
} else {
  createRoot(rootElement).render(app);
}
