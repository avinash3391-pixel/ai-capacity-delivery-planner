import { lazy, Suspense, useState } from 'react';
import {
  Badge,
  Button,
  FluentProvider,
  ProgressBar,
  Spinner,
  Tooltip,
  teamsLightTheme,
  webDarkTheme,
  webLightTheme
} from '@fluentui/react-components';
import {
  BookOpen24Regular,
  Bot24Regular,
  BranchCompare24Regular,
  CalendarDataBar24Regular,
  Database24Regular,
  Flow24Regular,
  Home24Regular,
  PanelLeftContract24Regular,
  PanelLeftExpand24Regular,
  PeopleTeam24Regular,
  PersonCircle24Regular,
  ShieldError24Regular,
  Sparkle24Regular,
  WeatherMoon24Regular,
  WeatherSunny24Regular
} from '@fluentui/react-icons';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NavLink, Route, Routes, useLocation, useNavigate } from 'react-router';
import { inTeams, TEAM_ID, type ApiClient } from './api';
import { ApiProvider, useTeamQuery } from './hooks';
import { OverviewPage } from './pages/Overview';
import { RelayApp } from './relay/RelayApp';
import { usePlannerUi } from './store';
import { formatDate, verdictLabel, type Assessment } from './types';
import './app.css';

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
const SprintEstimatePage = lazy(() =>
  import('./pages/SprintEstimate').then((module) => ({ default: module.SprintEstimatePage }))
);
const TeamManagementPage = lazy(() =>
  import('./pages/TeamManagement').then((module) => ({ default: module.TeamManagementPage }))
);

const pages = [
  { path: '/', label: 'Overview', group: 'Delivery', icon: Home24Regular, element: <OverviewPage /> },
  {
    path: '/scenarios',
    label: 'Scenarios',
    group: 'Delivery',
    icon: BranchCompare24Regular,
    element: <ScenariosPage />
  },
  { path: '/assistant', label: 'Assistant', group: 'Delivery', icon: Bot24Regular, element: <AssistantPage /> },
  {
    path: '/sprint',
    label: 'Sprint estimate',
    group: 'Delivery',
    icon: CalendarDataBar24Regular,
    element: <SprintEstimatePage />
  },
  {
    path: '/capacity',
    label: 'Capacity & skills',
    group: 'Team',
    icon: PeopleTeam24Regular,
    element: <CapacityPage />
  },
  { path: '/dependencies', label: 'Dependencies', group: 'Team', icon: Flow24Regular, element: <DependenciesPage /> },
  {
    path: '/team-management',
    label: 'Team setup',
    group: 'Team',
    icon: PeopleTeam24Regular,
    element: <TeamManagementPage />
  },
  { path: '/risks', label: 'Risks', group: 'Team', icon: ShieldError24Regular, element: <RisksPage /> },
  {
    path: '/forecast',
    label: 'Forecast',
    group: 'Intelligence',
    icon: CalendarDataBar24Regular,
    element: <ForecastPage />
  },
  {
    path: '/knowledge',
    label: 'Knowledge',
    group: 'Intelligence',
    icon: BookOpen24Regular,
    element: <KnowledgePage />
  },
  {
    path: '/health',
    label: 'Data health',
    group: 'Intelligence',
    icon: Database24Regular,
    element: <DataHealthPage />
  }
];

const navGroups = ['Delivery', 'Team', 'Intelligence'] as const;
const verdictColor = {
  FEASIBLE: 'success',
  AT_RISK: 'warning',
  NOT_FEASIBLE: 'danger',
  NOT_ENOUGH_DATA: 'informative'
} as const;

function Workspace() {
  const location = useLocation();
  const navigate = useNavigate();
  const assessment = useTeamQuery<Assessment>('assessment');
  const navigationCollapsed = usePlannerUi((state) => state.navigationCollapsed);
  const theme = usePlannerUi((state) => state.theme);
  const density = usePlannerUi((state) => state.density);
  const toggleNavigation = usePlannerUi((state) => state.toggleNavigation);
  const toggleTheme = usePlannerUi((state) => state.toggleTheme);
  const toggleDensity = usePlannerUi((state) => state.toggleDensity);
  const subPath = location.pathname.replace(/^\/classic/, '') || '/';
  const currentPage = pages.find((page) => page.path === subPath) ?? pages[0];
  const data = assessment.data;

  return (
    <div
      className={`planner-shell ${navigationCollapsed ? 'planner-shell--collapsed' : ''} planner-shell--${density}`}
      data-theme={inTeams ? 'light' : theme}
    >
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <aside className="planner-sidebar">
        <div className="planner-brand">
          <span className="planner-brand__mark" aria-hidden="true">
            <Sparkle24Regular />
          </span>
          <span className="planner-brand__copy">
            <strong>Delivery</strong>
            <span>Intelligence</span>
          </span>
          <Tooltip content={navigationCollapsed ? 'Expand navigation' : 'Collapse navigation'} relationship="label">
            <Button
              appearance="transparent"
              icon={navigationCollapsed ? <PanelLeftExpand24Regular /> : <PanelLeftContract24Regular />}
              onClick={toggleNavigation}
              aria-label={navigationCollapsed ? 'Expand navigation' : 'Collapse navigation'}
              className="planner-sidebar__collapse"
            />
          </Tooltip>
        </div>

        <nav className="planner-nav" aria-label="Planner sections">
          {navGroups.map((group) => (
            <div className="planner-nav__group" key={group}>
              <span className="planner-nav__label">{group}</span>
              {pages
                .filter((page) => page.group === group)
                .map((page) => {
                  const Icon = page.icon;
                  return (
                    <NavLink
                      key={page.path}
                      to={page.path === '/' ? '/classic' : `/classic${page.path}`}
                      end
                      className={({ isActive }) => `planner-nav__link ${isActive ? 'planner-nav__link--active' : ''}`}
                    >
                      <Icon />
                      <span>{page.label}</span>
                    </NavLink>
                  );
                })}
            </div>
          ))}
        </nav>

        <div className="planner-sidebar__status">
          <span>Live assessment</span>
          {data ? (
            <>
              <div>
                <strong>{verdictLabel[data.verdict]}</strong>
                <Badge appearance="tint" color={verdictColor[data.verdict]}>
                  {data.evidence.plan.healthScore}/100
                </Badge>
              </div>
              <ProgressBar value={data.evidence.plan.healthScore / 100} aria-label="Planning risk index" />
              <small>Earliest {formatDate(data.evidence.schedule.earliestCompletionDate)}</small>
            </>
          ) : (
            <small>{assessment.isLoading ? 'Refreshing planning data…' : 'Planning data unavailable'}</small>
          )}
        </div>
      </aside>

      <div className="planner-workspace">
        <header className="planner-topbar">
          <div className="planner-topbar__context">
            <span className="planner-team">Team {TEAM_ID}</span>
            <span className="planner-topbar__divider" aria-hidden="true">
              /
            </span>
            <strong>{currentPage.label}</strong>
            <NavLink to="/" className="planner-topbar__back">
              Back to Relay
            </NavLink>
          </div>
          <div className="planner-topbar__actions">
            {data && (
              <span className="planner-asof">As of {formatDate(data.evidence.dates.asOfDate)}</span>
            )}
            {!inTeams && (
              <Tooltip content={theme === 'light' ? 'Use dark theme' : 'Use light theme'} relationship="label">
                <Button
                  appearance="transparent"
                  aria-label={theme === 'light' ? 'Use dark theme' : 'Use light theme'}
                  icon={theme === 'light' ? <WeatherMoon24Regular /> : <WeatherSunny24Regular />}
                  onClick={toggleTheme}
                />
              </Tooltip>
            )}
            <Tooltip
              content={density === 'comfortable' ? 'Use compact density' : 'Use comfortable density'}
              relationship="label"
            >
              <Button
                appearance="transparent"
                aria-label={density === 'comfortable' ? 'Use compact density' : 'Use comfortable density'}
                icon={<PanelLeftContract24Regular />}
                onClick={toggleDensity}
              />
            </Tooltip>
            <Button appearance="primary" icon={<Sparkle24Regular />} onClick={() => navigate('/classic/assistant')}>
              Ask planner
            </Button>
            <span className="planner-avatar" role="img" aria-label="Signed in as delivery manager">
              <PersonCircle24Regular />
            </span>
          </div>
        </header>

        <main id="main">
          <Suspense
            fallback={
              <div className="page-loading">
                <Spinner label="Loading workspace" />
              </div>
            }
          >
            <Routes>
              {pages.map((page) => (
                <Route key={page.path} path={page.path === '/' ? '' : page.path.slice(1)} element={page.element} />
              ))}
            </Routes>
          </Suspense>
        </main>
      </div>
    </div>
  );
}

export function App({ client, queryClient }: { client: ApiClient; queryClient?: QueryClient }) {
  const [queries] = useState(
    () => queryClient ?? new QueryClient({ defaultOptions: { queries: { retry: 1, staleTime: 60_000 } } })
  );
  return (
    <QueryClientProvider client={queries}>
      <ApiProvider client={client}>
        <Routes>
          <Route path="/classic/*" element={<ClassicWorkspace />} />
          <Route path="*" element={<RelayApp />} />
        </Routes>
      </ApiProvider>
    </QueryClientProvider>
  );
}

/** The earlier single-team Fluent planner, kept under /classic while Relay is the main experience. */
function ClassicWorkspace() {
  const theme = usePlannerUi((state) => state.theme);
  return (
    <FluentProvider theme={inTeams ? teamsLightTheme : theme === 'dark' ? webDarkTheme : webLightTheme}>
      <Workspace />
    </FluentProvider>
  );
}
