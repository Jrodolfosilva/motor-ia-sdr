import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { setupApp } from './install';
import { setupRoutes } from './route';
import './styles.css';

setupRoutes();
setupApp();
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
