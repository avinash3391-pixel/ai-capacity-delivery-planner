/** Response shapes of the /v1/relay API (see packages/data/src/relay-service.ts). */
import type {
  Loan,
  Proposal,
  RequirementForecast,
  ResourceRequest,
  Sprint,
  StartDriver,
  StoryStatus,
  TeamInfo,
  Weekday,
  Workspace
} from '@planner/domain/relay';

export type {
  Member,
  Requirement,
  Story,
  StoryStatus,
  Weekday,
  Workspace,
  Sprint,
  RequirementForecast
} from '@planner/domain/relay';

export interface StoryScheduleOk {
  ok: true;
  closed: boolean;
  person: string | null;
  startDate: string | null;
  endDate: string;
  startSprint: number | null;
  endSprint: number | null;
  driver: StartDriver | null;
  hoursBySprint: Record<string, number>;
}

export type StorySchedule = StoryScheduleOk | { ok: false; reason: string };

export interface ProgressRow {
  id: string;
  requirementId: string;
  title: string;
  estimate: number;
  logged: number;
  remaining: number;
  status: StoryStatus;
  assigneeId: string | null;
  sprintId: number | null;
  blocker?: string;
  readyOn?: string | null;
  subtasks: { id: string; title: string; effort: number; type?: 'Bug' | 'Subtask' }[];
}

export interface SprintView {
  totals: { cap: number; used: number };
  /** Working days of this team's calendar in the sprint (its location's holidays removed). */
  workingDays: number;
  gross: number;
  scope: { stories: number; inJira: number; drafts: number; requirementIds: string[] };
  progress: {
    rows: ProgressRow[];
    counts: Record<StoryStatus, number>;
    total: number;
    closed: number;
    remaining: number;
    estimated: number;
    logged: number;
    draftsInSprint: number;
  };
  carryover: (ProgressRow & { carry: number; finish: string | null; reason: string | null })[];
}

export interface ReviewItem {
  level: 'error' | 'warning';
  storyId?: string;
  requirementId?: string;
  message: string;
}

export interface WorkspaceView {
  version: number;
  canManage: boolean;
  calendar: { sprints: Sprint[]; holidays: string[]; locations: { id: string; name: string; holidays: string[] }[] };
  teamCalendar: { location: string; hoursPerDay: number; workingWeekdays: Weekday[]; productiveHours: number };
  workspace: Workspace;
  schedule: {
    result: Record<string, StorySchedule>;
    issues: { id: string; reason: string }[];
    utilization: Record<string, { id: string; cap: number; used: number }[]>;
    forecasts: RequirementForecast[];
  };
  perSprint: Record<string, SprintView>;
  roadmap: { requirementId: string; hoursBySprint: Record<string, number>; finishSprint: number | null }[];
  review: ReviewItem[];
  canApprove: boolean;
  canResetDemo?: boolean;
  loans: Loan[];
  providers: { breakdown: string; jira: string };
}

export interface CommandResult {
  label: string;
  view: WorkspaceView;
}

export interface AllocationPreview {
  assignments: {
    storyId: string;
    title: string;
    skill: string;
    assigneeId: string | null;
    sprintId: number | null;
    manual: boolean;
    finish: string | null;
    reason: string | null;
    qualified: string[];
  }[];
  sprints: Record<string, { cap: number; used: number }>;
  forecasts: RequirementForecast[];
  issues: { id: string; reason: string }[];
}

export interface ScenarioPreview {
  lostBySprint: { sprintId: number; hours: number }[];
  lostHours: number;
  impact: { id: string; current: RequirementForecast; withLeave: RequirementForecast; recovery: RequirementForecast }[];
  changes: {
    storyId: string;
    before: { assigneeId: string | null; sprintId: number | null };
    after: { assigneeId: string | null; sprintId: number | null };
  }[];
  restores: boolean;
  notes: string[];
}

export interface MaskedPerson {
  id: string;
  teamId: string;
  alias: string;
  name: string | null;
  label: string;
  role: string;
  color: string;
}

export interface TeamMetrics {
  cap: number;
  used: number;
  free: number;
  demand: number;
  gap: number;
  overdue: number;
  people: number;
  idle: number;
  incomplete: boolean;
}

export interface ExchangeTeam extends TeamInfo {
  canManage: boolean;
  metrics: TeamMetrics;
  people: (MaskedPerson & { skills: string[]; cap: number; used: number; free: number; visiting: boolean })[];
}

export interface ExchangeRequest extends ResourceRequest {
  status: string;
  hours: number;
  allocated: number;
  active: number;
  pending: number;
  canManage: boolean;
}

export interface ExchangeProposal extends Omit<Proposal, 'signature'> {
  recipientTeamId?: string;
  person: MaskedPerson;
  canApproveDonor: boolean;
  canActivate: boolean;
  canCancel: boolean;
}

export interface ExchangeLoan extends Loan {
  person: MaskedPerson;
  canReturn: boolean;
  canExtend: boolean;
}

export interface ExchangeView {
  version: number;
  sprintId: number;
  sprints: Sprint[];
  teams: ExchangeTeam[];
  requests: ExchangeRequest[];
  proposals: ExchangeProposal[];
  loans: ExchangeLoan[];
  skillBalance: { skill: string; supply: number; requested: number }[];
}

export interface ForecastLite {
  id: string;
  end: string | null;
  status: string;
}

export interface ExchangeMatch {
  donorTeamId: string;
  person: MaskedPerson;
  personId: string;
  consolidate: boolean;
  hours: number;
  moved: { id: string; title: string; from: string; to: string; hours: number; sprintId: number }[];
  beforeGap: number;
  afterGap: number;
  utilized: number;
  transfer: {
    sprintId: number;
    donorCap: [number, number];
    recipientCap: [number, number];
    donorUtil: [number, number];
  }[];
  donorForecasts: { before: ForecastLite[]; after: ForecastLite[] };
  recipientForecasts: { before: ForecastLite[]; after: ForecastLite[] };
}

export interface RelayTeam extends TeamInfo {
  member: boolean;
  canManage: boolean;
}

export interface RelayPrincipal {
  userId: string;
  roles: ('ADMIN' | 'PROGRAM' | 'MANAGER' | 'TEAM_LEAD' | 'VIEWER')[];
  teamIds: string[];
  groups?: string[];
  name?: string;
}

export interface ProgramTeam extends TeamInfo {
  canManage: boolean;
  engineers: number;
  capacity: number;
  scheduled: number;
  unreserved: number;
  utilization: number;
  health: 'At risk' | 'Needs planning' | 'Feasible';
  atRisk: {
    id: string;
    title: string;
    target: string | null;
    forecast: string | null;
    remaining: number;
  }[];
  blocked: {
    id: string;
    title: string;
    blocker: string | null;
    dependsOn: string[];
    assigneeId: string | null;
  }[];
  issues: { id: string; reason: string }[];
  incomplete: boolean;
  sprintGap: number;
  idle: number;
  openRequests: number;
  activeLoans: number;
  people: (MaskedPerson & {
    skills: string[];
    cap: number;
    used: number;
    free: number;
    visiting: boolean;
  })[];
}

export interface ProgramPortfolioView {
  scope: 'program';
  readOnly: boolean;
  asOf: string;
  sprint: Sprint;
  sprints: Sprint[];
  totals: {
    teams: number;
    engineers: number;
    capacity: number;
    scheduled: number;
    unreserved: number;
    atRiskTeams: number;
    atRiskRequirements: number;
    blockedItems: number;
    sprintGap: number;
    health: 'At risk' | 'Needs planning' | 'Feasible';
  };
  teams: ProgramTeam[];
  skillBalance: { skill: string; supply: number; requested: number }[];
  openRequests: ExchangeRequest[];
  activeLoans: ExchangeLoan[];
  providers: { breakdown: string; jira: string };
}

export interface AssistantAnswer {
  text: string;
  table?: { columns: string[]; rows: string[][] };
  action?: { label: string; kind: 'navigate' | 'scenario'; target: string; payload?: Record<string, string> };
  grounded: true;
  priorities?: {
    severity: 'high';
    title: string;
    detail: string;
    jiraIds: string[];
  }[];
  followUps?: string[];
  orchestration?: {
    provider: string;
    intent: string;
    routedBy: 'model' | 'rules';
    tools: string[];
    usedModel: boolean;
    fallbackReason?: string;
  };
}
