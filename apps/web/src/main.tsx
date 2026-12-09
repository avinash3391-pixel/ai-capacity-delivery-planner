import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import { createApiClient, defaultTokenSource, usesEntra } from './api';
import { App } from './App';
import { identityHeaders } from './relay/identity';

const root = document.getElementById('root');
if (root) {
  createRoot(root).render(
    <StrictMode>
      <BrowserRouter>
        <App client={createApiClient(undefined, defaultTokenSource(), undefined, usesEntra ? undefined : identityHeaders)} />
      </BrowserRouter>
    </StrictMode>
  );
}
