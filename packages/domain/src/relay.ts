/** Relay workspace model: one team's members, requirements (Aha!), stories (Jira) and plan state. */

export const STORY_STATUSES = ['To do', 'In progress', 'In review', 'Blocked', 'Closed'] as const;
export type StoryStatus = (typeof STORY_STATUSES)[number];
export type Priority = 'P1' | 'P2' | 'P3';
export type PlanStage = 'Draft' | 'Approved' | 'Published';

export interface SprintDef {
  id: number;
  name: string;
  start: string;
  end: string;
}

export interface Sprint extends SprintDef {
  /** Working days of the default calendar (Mon–Fri minus the default location's holidays). */
  days: string[];
}

/** ISO weekday numbers: 1 = Monday … 7 = Sunday. */
export type Weekday = 1 | 2 | 3 | 4 | 5 | 6 | 7;

export interface LocationCalendar {
  name: string;
  holidays: string[];
}

export interface Calendar {
  sprints: SprintDef[];
  /** Holidays of the default location; kept for callers that only know one calendar. */
  holidays: string[];
  /** Working weekdays when neither the team nor the person sets them. Default Mon–Fri. */
  workingWeekdays?: Weekday[];
  /** Public-holiday calendars by location id, e.g. "IN", "UK", "US". */
  locations?: Record<string, LocationCalendar>;
  /** Location used when a team or person does not set one. */
  defaultLocation?: string;
  /** Working days scheduled after the last sprint, so late work still gets a finish date. */
  overflowDays?: number;
}

/** Team working-time defaults. People can override hours, weekdays and location. */
export interface TeamCalendar {
  location?: string;
  /** Gross hours per working day before the reserve. Default 8. */
  hoursPerDay?: number;
  /** Default Mon–Fri. */
  workingWeekdays?: Weekday[];
}

export interface LeaveRange {
  start: string;
  end: string;
  reason?: string;
}

export interface Member {
  id: string;
  name: string;
  role: string;
  skills: string[];
  /** Gross working hours per working day before the support reserve. */
  work: number;
  /** Working weekdays for a part-time pattern; the team's working week when absent. */
  weekdays?: Weekday[];
  /** Holiday calendar location; the team's location when absent. */
  location?: string;
  color: string;
  leave: LeaveRange[];
  /** A visiting engineer on loan from another team: capacity is exactly loanDays. */
  loanOnly?: boolean;
  homeId?: string;
  homeTeam?: string;
  loanId?: string;
  loanDays?: Record<string, number>;
  /** Hours per day lent to other teams. */
  lentDays?: Record<string, number>;
}

export interface Requirement {
  id: string;
  jira: string;
  title: string;
  priority: Priority;
  /** Requested completion date. */
  target: string;
  color: string;
  description: string;
  criteria: string[];
  status: 'New' | 'Planned' | 'Done';
  /** Manager decision: earliest sprint the work may start in. */
  startSprint?: number;
  /** Manager decision: sprint the requirement must finish in (sets target to the sprint end). */
  targetSprint?: number;
}

export interface Subtask {
  id: string;
  title: string;
  effort: number;
  type?: 'Bug' | 'Subtask';
}

export interface Story {
  id: string;
  requirementId: string;
  title: string;
  /** Original estimate in hours. */
  estimate: number;
  skill: string;
  assigneeId: string | null;
  dependsOn: string[];
  type: 'Story' | 'Bug' | 'Task';
  /** Requested starting sprint; null while in the backlog. */
  sprintId: number | null;
  /** Imported from Jira before planning; its owner and sprint are fixed by Jira. */
  imported: boolean;
  /** Published to Jira by an approved plan. */
  published: boolean;
  /** The manager set owner or sprint by hand; auto-allocation keeps it unless told otherwise. */
  manual?: boolean;
  status: StoryStatus;
  logged: number;
  remaining?: number;
  closedOn?: string;
  readyOn?: string | null;
  blocker?: string;
  /** Another engineer whose work is required to unblock this Jira item. */
  blockerOwnerId?: string;
  /** The predecessor Jira item or external deliverable owned by blockerOwnerId. */
  blockerItemId?: string;
  acceptance: string;
  description: string;
  subtasks: Subtask[];
  jiraSprintId?: number | null;
  jiraAssigneeId?: string | null;
}

export interface HistoryEntry {
  label: string;
  time: string;
  actor?: string;
}

export interface Workspace {
  teamId: string;
  teamName: string;
  module: string;
  asOf: string;
  members: Member[];
  requirements: Requirement[];
  stories: Story[];
  /** Support, meetings and administration reserve, as a percentage of daily hours. */
  reserve: number;
  /** Team working-time defaults (location, hours per day, working week). */
  calendar?: TeamCalendar;
  stage: PlanStage;
  goal: string;
  history: HistoryEntry[];
}

export interface Slot {
  i: number;
  h: number;
}

export type ScheduleReason =
  | 'Circular dependency'
  | 'Unresolved blocker'
  | 'Unscheduled dependency'
  | 'Missing estimate'
  | 'Insufficient capacity'
  | 'No qualified assignee';

export type StartDriver =
  | { kind: 'dependency'; storyId: string; finish: string }
  | { kind: 'capacity'; busyUntil: string }
  | { kind: 'sprint-start'; sprintId: number }
  | { kind: 'snapshot' }
  | { kind: 'blocker'; readyOn: string };

export interface ScheduledStory {
  ok: true;
  closed?: boolean;
  person: string | null;
  start: number;
  end: number;
  slots: Slot[];
  startDate: string | null;
  endDate: string;
  startSprint: number | null;
  endSprint: number | null;
  /** Why the story starts when it does. */
  driver?: StartDriver;
}

export interface UnscheduledStory {
  ok: false;
  reason: ScheduleReason;
}

export type StoryResult = ScheduledStory | UnscheduledStory;

export type ForecastStatus = 'Not planned' | 'Needs planning' | 'At risk' | 'On track';

export interface RequirementForecast {
  id: string;
  effort: number;
  end: string | null;
  status: ForecastStatus;
  count: number;
  closed: number;
  remaining: number;
}

export interface MemberLoad {
  id: string;
  cap: number;
  used: number;
}

export interface ScheduleOutput {
  result: Record<string, StoryResult>;
  issues: { id: string; reason: ScheduleReason }[];
  utilization: Record<number, MemberLoad[]>;
  forecasts: RequirementForecast[];
  days: { date: string; sprint: number | null }[];
}

// ---------- Capacity exchange ----------

export interface TeamInfo {
  id: string;
  name: string;
  module: string;
  color: string;
  initials: string;
  manager: string;
}

export interface ResourceRequest {
  id: string;
  teamId: string;
  skill: string;
  count: number;
  pct: 50 | 100;
  from: number;
  to: number;
  priority: 'P1' | 'P2' | 'P3';
  reason: string;
  createdBy?: string;
  cancelled?: boolean;
}

export interface TimelineEvent {
  at: string;
  actor: string;
  text: string;
}

export type ProposalStatus = 'Requested' | 'Donor approved' | 'Active' | 'Declined' | 'Cancelled';

export interface Proposal {
  id: string;
  requestId: string;
  donorTeamId: string;
  personId: string;
  consolidate: boolean;
  status: ProposalStatus;
  signature: string;
  timeline: TimelineEvent[];
}

export interface MovedStory {
  id: string;
  title: string;
  from: string;
  to: string;
  hours: number;
  sprintId: number;
}

export interface Loan {
  id: string;
  requestId: string;
  donorTeamId: string;
  recipientTeamId: string;
  personId: string;
  visitorId: string;
  from: number;
  to: number;
  pct: 50 | 100;
  skill: string;
  hours: number;
  dayHours: Record<string, number>;
  moved: MovedStory[];
  status: 'Active' | 'Returned';
  returnedOn?: string;
}

export interface Network {
  teams: TeamInfo[];
  workspaces: Record<string, Workspace>;
  requests: ResourceRequest[];
  proposals: Proposal[];
  loans: Loan[];
  next: number;
}
