import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { NavLink, Route, Routes, useLocation, useNavigate } from 'react-router';
import { ApiError, usesEntra } from '../api';
import { useCommand, usePrincipal, useProgramPortfolio, useTeams, useWorkspace } from './hooks';
import { ALL_PROGRAM_TEAMS, useIdentity, useRelayUi } from './identity';
import type { ProgramPortfolioView, Sprint, WorkspaceView } from './types';
import { errorMessage, Icon, Loading, range, ToastProvider, useToast } from './ui';
import { OverviewPage } from './pages/Overview';
import { ProgramOverviewPage } from './pages/Program';
import { PlanningPage } from './pages/Planning';
import { TeamPage } from './pages/Team';
import { ExchangePage } from './pages/Exchange';
import { AssistantPage, ChatPanel, ProgramAssistantPage } from './pages/Assistant';
import { SettingsPage } from './pages/Settings';
import './relay.css';
import './relay-extra.css';

interface RelayContextValue {
  teamId: string;
  view: WorkspaceView;
  sprint: Sprint;
  run: (command: Record<string, unknown> & { kind: string }) => Promise<boolean>;
  busy: boolean;
  member: (id: string | null | undefined) => WorkspaceView['workspace']['members'][number] | undefined;
}

const RelayContext = createContext<RelayContextValue | undefined>(undefined);

export function useRelay(): RelayContextValue {
  const value = useContext(RelayContext);
  if (!value) throw new Error('Relay context is missing.');
  return value;
}

const ProgramContext = createContext<ProgramPortfolioView | undefined>(undefined);

export function useProgram(): ProgramPortfolioView {
  const value = useContext(ProgramContext);
  if (!value) throw new Error('Program context is missing.');
  return value;
}

const NAV: [string, string, string][] = [
  ['/', 'Overview', 'overview'],
  ['/planning', 'Sprint planning', 'plan'],
  ['/team', 'My team', 'team'],
  ['/exchange', 'Capacity exchange', 'layers'],
  ['/assistant', 'AI assistant', 'ai'],
  ['/settings', 'Settings', 'settings']
];

const PROGRAM_NAV: [string, string, string][] = [
  ['/', 'Overview', 'overview'],
  ['/exchange', 'Capacity exchange', 'layers'],
  ['/assistant', 'AI assistant', 'ai']
];

function IdentitySwitcher() {
  const teams = useTeams();
  const { teamId, role, setIdentity } = useIdentity();
  const setProgramTeamId = useRelayUi((state) => state.setProgramTeamId);
  if (usesEntra) return null;
  return (
    <label className="identity-switch">
      <span>Acting as</span>
      <select
        aria-label="Acting as"
        value={`${teamId}|${role}`}
        onChange={(event) => {
          const [nextTeam, nextRole] = event.target.value.split('|');
          setIdentity(nextTeam, nextRole as 'MANAGER' | 'PROGRAM' | 'VIEWER');
          if (nextRole === 'PROGRAM') setProgramTeamId(ALL_PROGRAM_TEAMS);
        }}
      >
        {(teams.data ?? [{ id: teamId, name: teamId, manager: 'Manager' }]).map((team) => (
          <option key={team.id} value={`${team.id}|MANAGER`}>
            {team.manager} · {team.name} manager
          </option>
        ))}
        <option value={`${teamId}|VIEWER`}>Viewer · read-only</option>
        <option value={`${teamId}|PROGRAM`}>Program manager · all teams, read-only</option>
      </select>
    </label>
  );
}

function ProgramScopeSwitcher() {
  const teams = useTeams();
  const programTeamId = useRelayUi((state) => state.programTeamId);
  const setProgramTeamId = useRelayUi((state) => state.setProgramTeamId);
  const scope =
    programTeamId === ALL_PROGRAM_TEAMS
      ? 'All engineering teams'
      : (teams.data?.find((team) => team.id === programTeamId)?.name ?? programTeamId);
  return (
    <div className="program-scope-select">
      <label htmlFor="program-team-scope">View scope</label>
      <select
        id="program-team-scope"
        aria-label="Program team scope"
        value={programTeamId}
        onChange={(event) => setProgramTeamId(event.target.value)}
      >
        <option value={ALL_PROGRAM_TEAMS}>All engineering teams</option>
        {(teams.data ?? []).map((team) => (
          <option key={team.id} value={team.id}>
            {team.name}
          </option>
        ))}
      </select>
      <small className="program-scope-status">
        <Icon name="lock" size={11} /> Viewing {scope} · Read-only access
      </small>
    </div>
  );
}

function Shell({
  children,
  view,
  portfolio,
  programAccess = false
}: {
  children: ReactNode;
  view?: WorkspaceView;
  portfolio?: ProgramPortfolioView;
  programAccess?: boolean;
}) {
  const location = useLocation();
  const navigate = useNavigate();
  const [drawer, setDrawer] = useState(false);
  const { sprintId, setSprint } = useRelayUi();
  const team = view?.workspace;
  const nav = portfolio ? PROGRAM_NAV : NAV;
  const current =
    nav.find(([path]) => (path === '/' ? location.pathname === '/' : location.pathname.startsWith(path))) ?? nav[0];
  const onExchange = current[0] === '/exchange';
  const programOverview = Boolean(portfolio);
  const sprints = portfolio?.sprints ?? view?.calendar.sprints ?? [];
  const selectedSprintId = portfolio?.sprint.id ?? sprintId;
  const providers = portfolio?.providers ?? view?.providers;
  const readOnlyDrilldown = Boolean(programAccess && view && !view.canManage);
  return (
    <div className="shell">
      <aside className="sidebar" aria-label="Workspace navigation">
        <div className="brand">
          <div className="brand-mark">
            <Icon name="logo" size={25} />
          </div>
          <div>
            <strong>
              relay<span style={{ color: '#91a9ff' }}>.</span>
            </strong>
            <small>AI Delivery Planner</small>
          </div>
        </div>
        {programAccess ? (
          <div className="workspace program-workspace">
            <div className="team-icon">PG</div>
            <div>
              <strong>Program workspace</strong>
              <small>Cross-team · read-only intelligence</small>
              <ProgramScopeSwitcher />
            </div>
          </div>
        ) : (
          <div className="workspace">
            <div className="team-icon">{team?.teamName.slice(0, 2).toUpperCase() ?? '··'}</div>
            <div>
              <strong>Team {team?.teamName ?? '…'}</strong>
              <small>{team?.module ?? 'Engineering module'}</small>
            </div>
          </div>
        )}
        <div className="nav-label">Workspace</div>
        <nav aria-label="Relay sections">
          {nav.map(([path, label, icon]) => (
            <NavLink
              key={path}
              to={path}
              end={path === '/'}
              title={label}
              className={({ isActive }) => `nav-button ${isActive ? 'active' : ''}`}
            >
              <Icon name={icon} size={19} />
              <span>{label}</span>
              {icon === 'ai' && <span className="nav-badge">AI</span>}
            </NavLink>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <div className="integration">
            <div className="demo-label">Connections</div>
            <div>
              <i className="dot" />
              Aha! · mock
            </div>
            <div>
              <i className="dot" />
              Jira · {providers?.jira === 'mock' ? 'mock' : 'live'}
            </div>
            <div>
              <i className="dot" />
              AI · {providers?.breakdown.startsWith('ai:') ? providers.breakdown.slice(3) : 'deterministic'}
            </div>
          </div>
          <NavLink to="/classic" className="classic-link">
            Classic planner <Icon name="chevron" size={12} />
          </NavLink>
        </div>
      </aside>
      <main className="main">
        <header className="topbar">
          <div className="crumb">
            {programOverview
              ? 'Program workspace'
              : onExchange
                ? 'Engineering network'
                : `Team ${team?.teamName ?? ''}`}{' '}
            <Icon name="chevron" size={13} /> <strong>{current[1]}</strong>
          </div>
          <div className="top-actions">
            {!usesEntra && (
              <span className="pill gray demo-top">
                <i className="dot" /> Sandbox · Mock data
              </span>
            )}
            {readOnlyDrilldown && (
              <span className="pill gray" title="Program Managers can inspect this team but cannot change its plan">
                <Icon name="lock" size={12} /> Read-only
              </span>
            )}
            {!onExchange && (view || portfolio) && (
              <select
                aria-label="Selected sprint"
                value={selectedSprintId ?? ''}
                onChange={(event) => setSprint(Number(event.target.value))}
              >
                {sprints.map((sprint) => (
                  <option key={sprint.id} value={sprint.id}>
                    {sprint.name} · {range(sprint)}
                  </option>
                ))}
              </select>
            )}
            <IdentitySwitcher />
            <button
              type="button"
              className="btn ai"
              onClick={() => (programOverview ? navigate('/assistant') : setDrawer(true))}
            >
              <Icon name="ai" />
              Ask AI
            </button>
          </div>
        </header>
        <div className="content">{children}</div>
      </main>
      {drawer && view && (
        <div className="drawer-bg" onMouseDown={(event) => event.target === event.currentTarget && setDrawer(false)}>
          <aside className="chat-drawer" role="dialog" aria-label="AI assistant">
            <div className="dialog-head">
              <h2>AI assistant</h2>
              <button type="button" className="icon-btn" aria-label="Close" onClick={() => setDrawer(false)}>
                <Icon name="close" />
              </button>
            </div>
            <ChatPanel compact />
          </aside>
        </div>
      )}
    </div>
  );
}

function TeamRoutes({ teamId, programAccess = false }: { teamId: string; programAccess?: boolean }) {
  const workspace = useWorkspace(teamId);
  const { sprintId, setSprint } = useRelayUi();
  const command = useCommand(teamId);
  const toast = useToast();
  const view = workspace.data;
  const sprint = useMemo(() => {
    if (!view) return undefined;
    const open = view.calendar.sprints.find((entry) => entry.end >= view.workspace.asOf) ?? view.calendar.sprints[0];
    return view.calendar.sprints.find((entry) => entry.id === sprintId) ?? open;
  }, [view, sprintId]);
  useEffect(() => {
    if (sprint && sprintId !== sprint.id) setSprint(sprint.id);
  }, [sprint, sprintId, setSprint]);

  const run = useCallback(
    async (input: Record<string, unknown> & { kind: string }) => {
      if (!view) return false;
      try {
        const result = await command.mutateAsync({ command: input, expectedVersion: view.version });
        toast(result.label);
        return true;
      } catch (error) {
        if (error instanceof ApiError && error.status === 409) void workspace.refetch();
        toast(errorMessage(error), 'error');
        return false;
      }
    },
    [command, toast, view, workspace]
  );

  if (workspace.error) {
    return (
      <Shell programAccess={programAccess}>
        <div className="empty">
          <h3>Planning data unavailable</h3>
          <p>{errorMessage(workspace.error)}</p>
        </div>
      </Shell>
    );
  }
  if (!view || !sprint) {
    return (
      <Shell programAccess={programAccess}>
        <Loading />
      </Shell>
    );
  }
  const value: RelayContextValue = {
    teamId,
    view,
    sprint,
    run,
    busy: command.isPending,
    member: (id) => view.workspace.members.find((member) => member.id === id)
  };
  return (
    <RelayContext.Provider value={value}>
      <Shell view={view} programAccess={programAccess}>
        <Routes>
          <Route index element={<OverviewPage />} />
          <Route path="planning/:tab?" element={<PlanningPage />} />
          <Route path="team/:tab?" element={<TeamPage />} />
          <Route path="exchange/:tab?" element={<ExchangePage />} />
          <Route path="assistant" element={<AssistantPage />} />
          <Route path="settings" element={<SettingsPage />} />
        </Routes>
      </Shell>
    </RelayContext.Provider>
  );
}

function ProgramRoutes() {
  const { sprintId, setSprint } = useRelayUi();
  const portfolio = useProgramPortfolio(sprintId);
  const view = portfolio.data;
  useEffect(() => {
    if (view && sprintId !== view.sprint.id) setSprint(view.sprint.id);
  }, [setSprint, sprintId, view]);

  if (portfolio.error) {
    return (
      <Shell programAccess>
        <div className="empty">
          <h3>Program data unavailable</h3>
          <p>{errorMessage(portfolio.error)}</p>
        </div>
      </Shell>
    );
  }
  if (!view) {
    return (
      <Shell programAccess>
        <Loading />
      </Shell>
    );
  }
  return (
    <ProgramContext.Provider value={view}>
      <Shell portfolio={view} programAccess>
        <Routes>
          <Route index element={<ProgramOverviewPage />} />
          <Route path="exchange/:tab?" element={<ExchangePage />} />
          <Route path="assistant" element={<ProgramAssistantPage />} />
          <Route path="*" element={<ProgramOverviewPage />} />
        </Routes>
      </Shell>
    </ProgramContext.Provider>
  );
}

function RelayRoutes() {
  const principal = usePrincipal();
  const local = useIdentity();
  const { programTeamId } = useRelayUi();
  if (principal.error) {
    return (
      <Shell>
        <div className="empty">
          <h3>Identity unavailable</h3>
          <p>{errorMessage(principal.error)}</p>
        </div>
      </Shell>
    );
  }
  if (!principal.data) {
    return (
      <Shell>
        <Loading />
      </Shell>
    );
  }
  const programAccess = principal.data.roles.some((role) => role === 'PROGRAM' || role === 'ADMIN');
  if (programAccess) {
    return programTeamId === ALL_PROGRAM_TEAMS ? (
      <ProgramRoutes />
    ) : (
      <TeamRoutes teamId={programTeamId} programAccess />
    );
  }
  const teamId = usesEntra ? (principal.data.teamIds.find((entry) => entry !== '*') ?? local.teamId) : local.teamId;
  return <TeamRoutes teamId={teamId} />;
}

/** The Relay planning experience: Overview, Sprint planning, My team, Capacity exchange, AI assistant, Settings. */
export function RelayApp() {
  return (
    <div className="relay-app">
      <ToastProvider>
        <RelayRoutes />
      </ToastProvider>
    </div>
  );
}
