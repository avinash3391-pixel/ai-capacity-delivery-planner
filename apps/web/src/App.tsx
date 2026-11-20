import { lazy, Suspense, useState } from 'react';
import { FluentProvider, Spinner, teamsLightTheme, tokens, webLightTheme } from '@fluentui/react-components';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NavLink, Route, Routes } from 'react-router';
import { inTeams, type ApiClient } from './api';
import { ApiProvider } from './hooks';
import { OverviewPage } from './pages/Overview';

const CapacityPage = lazy(() => import('./pages/Capacity').then((module) => ({ default: module.CapacityPage })));
const DependenciesPage = lazy(() =>
  import('./pages/Dependencies').then((module) => ({ default: module.DependenciesPage }))
);
const insights = () => import('./pages/Insights');
const interactive = () => import('./pages/Interactive');
const ForecastPage = lazy(() => insights().then((module) => ({ default: module.ForecastPage })));
const RisksPage = lazy(() => insights().then((module) => ({ default: module.RisksPage })));
const KnowledgePage = lazy(() => insights().then((module) => ({ default: module.KnowledgePage })));
const DataHealthPage = lazy(() => insights().then((module) => ({ default: module.DataHealthPage })));
const ScenariosPage = lazy(() => interactive().then((module) => ({ default: module.ScenariosPage })));
const AssistantPage = lazy(() => interactive().then((module) => ({ default: module.AssistantPage })));

const pages = [
  { path: '/', label: 'Overview', element: <OverviewPage /> },
  { path: '/capacity', label: 'Capacity & skills', element: <CapacityPage /> },
  { path: '/dependencies', label: 'Dependencies', element: <DependenciesPage /> },
  { path: '/scenarios', label: 'Scenarios', element: <ScenariosPage /> },
  { path: '/forecast', label: 'Forecast', element: <ForecastPage /> },
  { path: '/risks', label: 'Risks', element: <RisksPage /> },
  { path: '/assistant', label: 'Assistant', element: <AssistantPage /> },
  { path: '/knowledge', label: 'Knowledge', element: <KnowledgePage /> },
  { path: '/health', label: 'Data health', element: <DataHealthPage /> }
];

export function App({ client, queryClient }: { client: ApiClient; queryClient?: QueryClient }) {
  const [queries] = useState(
    () => queryClient ?? new QueryClient({ defaultOptions: { queries: { retry: 1, staleTime: 60_000 } } })
  );
  return (
    <FluentProvider theme={inTeams ? teamsLightTheme : webLightTheme}>
      <QueryClientProvider client={queries}>
        <ApiProvider client={client}>
          <a
            href="#main"
            style={{ position: 'absolute', left: -9999 }}
            onFocus={(event) => (event.currentTarget.style.left = '8px')}
            onBlur={(event) => (event.currentTarget.style.left = '-9999px')}
          >
            Skip to content
          </a>
          <div style={{ display: 'grid', gridTemplateColumns: '220px 1fr', minHeight: '100vh' }}>
            <nav aria-label="Planner sections" style={{ padding: 16, borderRight: '1px solid #e1dfdd' }}>
              <ul style={{ listStyle: 'none', padding: 0, display: 'grid', gap: 8 }}>
                {pages.map((page) => (
                  <li key={page.path}>
                    <NavLink
                      to={page.path}
                      end
                      style={({ isActive }) => ({
                        color: tokens.colorBrandForeground1,
                        fontWeight: isActive ? 600 : 400
                      })}
                    >
                      {page.label}
                    </NavLink>
                  </li>
                ))}
              </ul>
            </nav>
            <main id="main" style={{ padding: 24 }}>
              <Suspense fallback={<Spinner label="Loading page" />}>
                <Routes>
                  {pages.map((page) => (
                    <Route key={page.path} path={page.path} element={page.element} />
                  ))}
                </Routes>
              </Suspense>
            </main>
          </div>
        </ApiProvider>
      </QueryClientProvider>
    </FluentProvider>
  );
}
