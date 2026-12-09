/** Relay application service: authorization, commands, previews and read views over the Relay engine and store. */
import type {
  Calendar,
  Network,
  Requirement,
  ScheduleOutput,
  Story,
  StoryStatus,
  Weekday,
  Workspace
} from '@planner/domain/relay';
import { Relay } from '@planner/planning';
import type { AuditLog } from './ports.js';
import { RelayConflictError, type RelaySnapshot, type RelayStore } from './relay-store.js';

export interface RelayActor {
  userId: string;
  name?: string;
  roles: string[];
  /** Teams the actor belongs to; "*" means every team. */
  teamIds: string[];
}

export class RelayAccessError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RelayAccessError';
  }
}

/** Produces a story breakdown for a requirement. AI providers must return the same shape; output is validated. */
export interface BreakdownProvider {
  readonly name: string;
  breakdown(requirement: Requirement, context: { skills: string[]; similar: Story[] }): Promise<Relay.BreakdownStory[]>;
}

export const deterministicBreakdownProvider: BreakdownProvider = {
  name: 'deterministic',
  breakdown: async (requirement) => Relay.deterministicBreakdown(requirement)
};

/** Writes approved work to Jira. The default records nothing externally (mock Jira). */
export interface JiraPublisher {
  readonly name: string;
  publish(teamId: string, stories: Story[]): Promise<{ created: number }>;
}

export const mockJiraPublisher: JiraPublisher = {
  name: 'mock',
  publish: async (_teamId, stories) => ({ created: stories.length })
};

export interface RelayServiceOptions {
  store: RelayStore;
  calendar: Calendar;
  seed: () => Network;
  audit?: AuditLog;
  breakdown?: BreakdownProvider;
  jira?: JiraPublisher;
  clock?: () => Date;
  /** Enables POST /v1/relay/demo/reset in local mock/in-memory sandboxes only. Never enable in production. */
  allowDemoReset?: boolean;
}

export type RelayCommand =
  | { kind: 'generate-breakdown'; requirementId: string }
  | {
      kind: 'save-story';
      story: Partial<Story> & { id?: string; requirementId: string; title: string; estimate: number; skill: string };
    }
  | { kind: 'delete-story'; storyId: string }
  | {
      kind: 'apply-allocation';
      assignments: { storyId: string; assigneeId: string | null; sprintId: number | null; manual: boolean }[];
    }
  | { kind: 'assign-story'; storyId: string; assigneeId?: string | null; sprintId?: number | null }
  | { kind: 'plan-requirement'; requirementId: string; startSprint?: number | null; targetSprint?: number | null }
  | {
      kind: 'apply-scenario';
      memberId: string;
      start: string;
      end: string;
      mode: 'leave' | 'recovery';
      includeManual?: boolean;
    }
  | { kind: 'approve' }
  | { kind: 'publish' }
  | {
      kind: 'sync-jira';
      storyId: string;
      status: StoryStatus;
      logged: number;
      remaining: number;
      readyOn?: string | null;
      blocker?: string;
    }
  | {
      kind: 'save-member';
      member: {
        id?: string;
        name: string;
        role: string;
        work: number;
        skills: string[];
        weekdays?: Weekday[] | null;
        location?: string | null;
      };
    }
  | { kind: 'remove-member'; memberId: string }
  | { kind: 'add-leave'; memberId: string; start: string; end: string; reason?: string }
  | { kind: 'remove-leave'; memberId: string; index: number }
  | { kind: 'set-reserve'; reserve: number }
  | { kind: 'set-team-calendar'; location: string; hoursPerDay: number; workingWeekdays: Weekday[] }
  | { kind: 'set-goal'; goal: string };

export type ExchangeCommand =
  | {
      kind: 'create-request';
      teamId: string;
      skill: string;
      count: number;
      pct: 50 | 100;
      from: number;
      to: number;
      priority: 'P1' | 'P2' | 'P3';
      reason: string;
    }
  | { kind: 'withdraw-request'; requestId: string }
  | { kind: 'propose'; requestId: string; donorTeamId: string; personId: string; consolidate: boolean }
  | { kind: 'approve-donor'; proposalId: string }
  | { kind: 'decline'; proposalId: string }
  | { kind: 'activate'; proposalId: string }
  | { kind: 'cancel'; proposalId: string }
  | { kind: 'return-loan'; loanId: string; effectiveDate?: string }
  | { kind: 'extend-loan'; loanId: string; toSprint: number };

const MANAGER_ROLES = ['MANAGER', 'ADMIN'];
const WEEKDAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** Sorted, de-duplicated ISO weekdays; null clears a personal pattern. Throws on an empty or invalid list. */
function validWeekdays(input: Weekday[] | null): Weekday[] | null {
  if (input === null) return null;
  const days = [...new Set(input)].sort((a, b) => a - b);
  if (!days.length || days.some((day) => !Number.isInteger(day) || day < 1 || day > 7)) {
    throw new Relay.RelayError('Choose at least one working day (Monday to Sunday).');
  }
  return days;
}

export const weekdayLabel = (days: Weekday[]) => {
  const sorted = [...days].sort((a, b) => a - b);
  const contiguous = sorted.every((day, index) => index === 0 || day === sorted[index - 1] + 1);
  return contiguous && sorted.length > 2
    ? `${WEEKDAY_NAMES[sorted[0] - 1]}–${WEEKDAY_NAMES[sorted[sorted.length - 1] - 1]}`
    : sorted.map((day) => WEEKDAY_NAMES[day - 1]).join(', ');
};
const isDraft = (story: Story) => !story.imported && !story.published;

export class RelayService {
  private readonly breakdownProvider: BreakdownProvider;
  private readonly jira: JiraPublisher;
  private readonly clock: () => Date;

  constructor(private readonly options: RelayServiceOptions) {
    this.breakdownProvider = options.breakdown ?? deterministicBreakdownProvider;
    this.jira = options.jira ?? mockJiraPublisher;
    this.clock = options.clock ?? (() => new Date());
  }

  get calendar() {
    return this.options.calendar;
  }

  private today() {
    return this.clock().toISOString().slice(0, 10);
  }

  /** The planning date follows the calendar: once today passes the stored date, every team plans from today. */
  private async snapshot(): Promise<RelaySnapshot> {
    const snap = (await this.options.store.load()) ?? (await this.options.store.seed(this.options.seed(), 'system'));
    const today = this.today();
    for (const ws of Object.values(snap.network.workspaces)) {
      if (ws.asOf < today) ws.asOf = today;
    }
    return snap;
  }

  // ---------- Authorization ----------

  canRead(actor: RelayActor, teamId: string) {
    return actor.teamIds.includes('*') || actor.teamIds.includes(teamId);
  }

  canManage(actor: RelayActor, teamId: string) {
    return this.canRead(actor, teamId) && actor.roles.some((role) => MANAGER_ROLES.includes(role));
  }

  private requireProgram(actor: RelayActor) {
    if (!actor.roles.some((role) => role === 'PROGRAM' || role === 'ADMIN')) {
      throw new RelayAccessError('Program-wide access requires the Program or Admin role.');
    }
  }

  private requireRead(actor: RelayActor, teamId: string) {
    if (!this.canRead(actor, teamId)) throw new RelayAccessError(`You do not have access to team ${teamId}.`);
  }

  private requireManage(actor: RelayActor, teamId: string) {
    if (!this.canManage(actor, teamId)) throw new RelayAccessError(`Only the ${teamId} manager can make this change.`);
  }

  private actorName(actor: RelayActor, network: Network, teamId?: string) {
    return actor.name ?? network.teams.find((team) => team.id === teamId)?.manager ?? actor.userId;
  }

  // ---------- Reads ----------

  async teams(actor: RelayActor) {
    const { network } = await this.snapshot();
    return network.teams.map((team) => ({
      ...team,
      member: this.canRead(actor, team.id),
      manager: team.manager,
      canManage: this.canManage(actor, team.id)
    }));
  }

  /** Authoritative all-team read view. It is intentionally separate from any command path. */
  async programPortfolio(actor: RelayActor, requestedSprintId?: number) {
    this.requireProgram(actor);
    const snap = await this.snapshot();
    const { network } = snap;
    const sprints = Relay.sprints(this.calendar);
    const asOf = Object.values(network.workspaces)
      .map((workspace) => workspace.asOf)
      .sort()
      .at(-1);
    const sprint =
      (requestedSprintId === undefined
        ? sprints.find((entry) => !asOf || entry.end >= asOf)
        : sprints.find((entry) => entry.id === requestedSprintId)) ?? sprints[0];
    if (!sprint || (requestedSprintId !== undefined && sprint.id !== requestedSprintId)) {
      throw new Relay.RelayError(`Unknown sprint. Choose one of ${sprints.map((entry) => entry.id).join(', ')}.`);
    }
    const exchange = this.describeExchange(snap, actor, sprint.id);
    const teams = network.teams
      .filter((team) => this.canRead(actor, team.id))
      .map((team) => {
        const ws = network.workspaces[team.id];
        const view = this.describeWorkspace(snap, ws, actor);
        const per = view.perSprint[sprint.id];
        const exchangeTeam = exchange.teams.find((entry) => entry.id === team.id);
        const atRisk = view.schedule.forecasts
          .filter((forecast) => forecast.status === 'At risk')
          .map((forecast) => {
            const requirement = ws.requirements.find((entry) => entry.id === forecast.id);
            return {
              id: forecast.id,
              title: requirement?.title ?? forecast.id,
              target: requirement?.target ?? null,
              forecast: forecast.end,
              remaining: forecast.remaining
            };
          });
        const blocked = per.progress.rows
          .filter((row) => row.status === 'Blocked')
          .map((row) => {
            const story = ws.stories.find((entry) => entry.id === row.id);
            return {
              id: row.id,
              title: row.title,
              blocker: row.blocker ?? null,
              dependsOn: story?.dependsOn ?? [],
              assigneeId: row.assigneeId
            };
          });
        const cap = per.totals.cap;
        const used = per.totals.used;
        const health = atRisk.length ? 'At risk' : view.schedule.issues.length ? 'Needs planning' : 'Feasible';
        return {
          ...team,
          canManage: this.canManage(actor, team.id),
          engineers: ws.members.filter((member) => !member.loanOnly).length,
          capacity: cap,
          scheduled: used,
          unreserved: cap - used,
          utilization: cap ? Math.round((used / cap) * 100) : 0,
          health,
          atRisk,
          blocked,
          issues: view.schedule.issues,
          incomplete: Boolean(exchangeTeam?.metrics.incomplete),
          sprintGap: exchangeTeam?.metrics.gap ?? 0,
          idle: exchangeTeam?.metrics.idle ?? 0,
          openRequests: exchange.requests.filter(
            (request) => request.teamId === team.id && !request.cancelled && request.active < request.count
          ).length,
          activeLoans: exchange.loans.filter(
            (loan) =>
              loan.status === 'Active' &&
              loan.from <= sprint.id &&
              loan.to >= sprint.id &&
              (loan.donorTeamId === team.id || loan.recipientTeamId === team.id)
          ).length,
          people: exchangeTeam?.people ?? []
        };
      });
    const totals = {
      teams: teams.length,
      engineers: teams.reduce((sum, team) => sum + team.engineers, 0),
      capacity: teams.reduce((sum, team) => sum + team.capacity, 0),
      scheduled: teams.reduce((sum, team) => sum + team.scheduled, 0),
      unreserved: teams.reduce((sum, team) => sum + team.unreserved, 0),
      atRiskTeams: teams.filter((team) => team.health === 'At risk').length,
      atRiskRequirements: teams.reduce((sum, team) => sum + team.atRisk.length, 0),
      blockedItems: teams.reduce((sum, team) => sum + team.blocked.length, 0),
      sprintGap: teams.reduce((sum, team) => sum + team.sprintGap, 0)
    };
    const health = teams.some((team) => team.health === 'At risk')
      ? 'At risk'
      : teams.some((team) => team.health === 'Needs planning' || team.incomplete)
        ? 'Needs planning'
        : 'Feasible';
    const openRequests = exchange.requests.filter((request) => !request.cancelled && request.active < request.count);
    const activeLoans = exchange.loans.filter(
      (loan) => loan.status === 'Active' && loan.from <= sprint.id && loan.to >= sprint.id
    );
    return {
      scope: 'program' as const,
      readOnly: actor.roles.includes('PROGRAM') && !actor.roles.includes('ADMIN'),
      asOf: asOf ?? this.today(),
      sprint,
      sprints,
      totals: { ...totals, health },
      teams,
      skillBalance: exchange.skillBalance,
      openRequests,
      activeLoans,
      providers: { breakdown: this.breakdownProvider.name, jira: this.jira.name }
    };
  }

  async workspaceView(actor: RelayActor, teamId: string) {
    this.requireRead(actor, teamId);
    const snap = await this.snapshot();
    const ws = snap.network.workspaces[teamId];
    if (!ws) throw new RelayAccessError(`Unknown team ${teamId}.`);
    return this.describeWorkspace(snap, ws, actor);
  }

  private describeWorkspace(snap: RelaySnapshot, ws: Workspace, actor: RelayActor) {
    const calendar = this.calendar;
    const out = Relay.schedule(ws, calendar);
    const sprints = Relay.sprints(calendar);
    const perSprint = Object.fromEntries(
      sprints.map((sprint) => {
        const scope = Relay.sprintScope(ws, out, sprint.id);
        return [
          sprint.id,
          {
            totals: Relay.sprintTotals(ws, out, sprint.id),
            workingDays: Relay.teamWorkingDates(calendar, ws, sprint.start, sprint.end).length,
            gross: ws.members
              .filter((member) => !member.loanOnly)
              .reduce(
                (sum, member) =>
                  sum +
                  member.work *
                    Relay.teamWorkingDates(calendar, ws, sprint.start, sprint.end).filter((day) =>
                      Relay.isWorkingDay(calendar, ws, member, day)
                    ).length,
                0
              ),
            scope: {
              stories: scope.stories.length,
              inJira: scope.inJira.length,
              drafts: scope.drafts.length,
              requirementIds: scope.requirementIds
            },
            progress: Relay.progress(ws, sprint.id),
            carryover: Relay.carryover(ws, calendar, sprint.id, out)
          }
        ];
      })
    );
    const loans = snap.network.loans.filter(
      (loan) => loan.donorTeamId === ws.teamId || loan.recipientTeamId === ws.teamId
    );
    return {
      version: snap.versions.workspaces[ws.teamId] ?? 0,
      canManage: this.canManage(actor, ws.teamId),
      calendar: {
        sprints,
        holidays: Relay.holidaysFor(calendar, Relay.teamLocation(calendar, ws)),
        locations: Object.entries(calendar.locations ?? {}).map(([id, entry]) => ({
          id,
          name: entry.name,
          holidays: entry.holidays
        }))
      },
      teamCalendar: {
        location: Relay.teamLocation(calendar, ws),
        hoursPerDay: ws.calendar?.hoursPerDay ?? Relay.DEFAULT_HOURS_PER_DAY,
        workingWeekdays: Relay.teamWeekdays(calendar, ws),
        productiveHours: Relay.standardProductiveDay(ws)
      },
      workspace: ws,
      schedule: compactSchedule(out),
      perSprint,
      roadmap: Relay.roadmap(ws, calendar, out).map((row) => ({
        requirementId: row.requirement.id,
        hoursBySprint: row.hoursBySprint,
        finishSprint: row.finishSprint
      })),
      review: Relay.review(ws, calendar, out),
      canApprove: Relay.canApprove(ws, calendar),
      canResetDemo: Boolean(
        this.options.allowDemoReset &&
          this.options.store.reset &&
          actor.roles.some((role) => MANAGER_ROLES.includes(role))
      ),
      loans,
      providers: { breakdown: this.breakdownProvider.name, jira: this.jira.name }
    };
  }

  /** Resets all in-memory demo workspaces and exchange state to the clean seed. Refused outside sandbox mode. */
  async resetDemo(actor: RelayActor) {
    if (!this.options.allowDemoReset || !this.options.store.reset) {
      throw new RelayAccessError('Demo reset is only enabled in local mock sandbox mode.');
    }
    if (!actor.roles.some((role) => MANAGER_ROLES.includes(role))) {
      throw new RelayAccessError('Only a manager or admin can reset the demo workspace.');
    }
    await this.options.store.reset(this.options.seed(), actor.userId);
    await this.options.audit?.append({
      teamId: 'network',
      actor: actor.userId,
      action: 'relay.demo.reset',
      details: { label: 'Demo data reset to clean baseline' }
    });
    return { label: 'Demo data reset to clean baseline' };
  }

  /** Allocation preview: the AI proposal, then the manager's overrides applied; nothing is saved. */
  async previewAllocation(
    actor: RelayActor,
    teamId: string,
    overrides: { storyId: string; assigneeId?: string | null; sprintId?: number | null }[] = []
  ) {
    this.requireRead(actor, teamId);
    const snap = await this.snapshot();
    const ws = snap.network.workspaces[teamId];
    if (!ws.stories.some(isDraft)) throw new Relay.RelayError('Generate or add draft stories first.');
    let next = Relay.autoPlan(ws, this.calendar);
    for (const change of overrides) next = Relay.assignStory(next, change.storyId, change);
    const out = Relay.schedule(next, this.calendar);
    const manual = new Set(overrides.map((change) => change.storyId));
    return {
      assignments: next.stories.filter(isDraft).map((story) => {
        const entry = out.result[story.id];
        return {
          storyId: story.id,
          title: story.title,
          skill: story.skill,
          assigneeId: story.assigneeId,
          sprintId: story.sprintId,
          manual: manual.has(story.id) || Boolean(story.manual),
          finish: entry?.ok ? entry.endDate : null,
          reason: entry && !entry.ok ? entry.reason : null,
          qualified: ws.members.filter((member) => member.skills.includes(story.skill)).map((member) => member.id)
        };
      }),
      sprints: Object.fromEntries(
        this.calendar.sprints.map((sprint) => [sprint.id, Relay.sprintTotals(next, out, sprint.id)])
      ),
      forecasts: out.forecasts,
      issues: out.issues
    };
  }

  async previewScenario(actor: RelayActor, teamId: string, change: Relay.LeaveChange, includeManual = false) {
    this.requireRead(actor, teamId);
    const snap = await this.snapshot();
    const result = Relay.simulateLeave(snap.network.workspaces[teamId], this.calendar, change, { includeManual });
    return {
      lostBySprint: result.lostBySprint,
      lostHours: result.lostHours,
      impact: result.impact,
      changes: result.changes,
      restores: result.restores,
      notes: result.notes
    };
  }

  // ---------- Commands ----------

  async execute(actor: RelayActor, teamId: string, command: RelayCommand, expectedVersion?: number) {
    this.requireManage(actor, teamId);
    const snap = await this.snapshot();
    const current = snap.network.workspaces[teamId];
    const version = snap.versions.workspaces[teamId] ?? 0;
    if (expectedVersion !== undefined && expectedVersion !== version) throw new RelayConflictError();
    const calendar = this.calendar;
    const now = this.clock().toISOString();
    const name = this.actorName(actor, snap.network, teamId);
    let next = structuredClone(current);
    let label = '';
    let keepStage = false;
    switch (command.kind) {
      case 'generate-breakdown': {
        const requirement = next.requirements.find((req) => req.id === command.requirementId);
        if (!requirement) throw new Relay.RelayError('Requirement not found.');
        if (next.stories.some((story) => story.requirementId === requirement.id)) {
          throw new Relay.RelayError('This requirement already has engineering stories.');
        }
        const skills = [...new Set(next.members.flatMap((member) => member.skills))];
        const similar = next.stories.filter((story) => story.status === 'Closed').slice(0, 20);
        let source = this.breakdownProvider.name;
        let stories: Relay.BreakdownStory[];
        try {
          stories = validateBreakdown(await this.breakdownProvider.breakdown(requirement, { skills, similar }), skills);
        } catch {
          source = 'deterministic (AI output rejected)';
          stories = Relay.deterministicBreakdown(requirement);
        }
        const drafts = Relay.toDraftStories(requirement, stories, new Set(next.stories.map((story) => story.id)));
        next.stories.push(...drafts);
        label = `Generated ${drafts.length} draft stories · ${drafts.reduce((sum, story) => sum + story.estimate, 0)}h (${source})`;
        break;
      }
      case 'save-story': {
        const input = command.story;
        if (!input.title.trim() || !Number.isFinite(input.estimate) || input.estimate <= 0 || input.estimate > 400) {
          throw new Relay.RelayError('Enter a title and an estimate between 1 and 400 hours.');
        }
        const existing = input.id ? next.stories.find((story) => story.id === input.id) : undefined;
        const deps = input.dependsOn ?? existing?.dependsOn ?? [];
        if (deps.some((dep) => !next.stories.some((story) => story.id === dep) || dep === input.id)) {
          throw new Relay.RelayError('Dependencies must reference other existing stories.');
        }
        if (existing) {
          if (!isDraft(existing)) {
            existing.remaining = input.remaining ?? existing.remaining;
          } else {
            Object.assign(existing, {
              title: input.title.trim(),
              estimate: input.estimate,
              skill: input.skill,
              dependsOn: deps,
              acceptance: input.acceptance ?? existing.acceptance,
              description: input.description ?? existing.description
            });
          }
          if (hasCycle(next.stories)) throw new Relay.RelayError('That dependency would create a cycle.');
          label = `Updated ${existing.id}`;
        } else {
          const requirement = next.requirements.find((req) => req.id === input.requirementId);
          if (!requirement) throw new Relay.RelayError('Requirement not found.');
          const [draft] = Relay.toDraftStories(
            requirement,
            [
              {
                key: '01',
                title: input.title.trim(),
                estimate: input.estimate,
                skill: input.skill,
                dependsOn: [],
                acceptance: input.acceptance ?? ''
              }
            ],
            new Set(next.stories.map((story) => story.id))
          );
          draft.dependsOn = deps;
          next.stories.push(draft);
          label = `Added ${draft.id}`;
        }
        break;
      }
      case 'delete-story': {
        const story = next.stories.find((entry) => entry.id === command.storyId);
        if (!story) throw new Relay.RelayError('Story not found.');
        if (!isDraft(story)) throw new Relay.RelayError('Published work cannot be deleted here.');
        if (next.stories.some((entry) => entry.dependsOn.includes(story.id))) {
          throw new Relay.RelayError('Remove dependent story links before deleting.');
        }
        next.stories = next.stories.filter((entry) => entry.id !== story.id);
        label = `Removed draft ${story.id}`;
        break;
      }
      case 'apply-allocation': {
        for (const change of command.assignments) {
          const story = next.stories.find((entry) => entry.id === change.storyId);
          if (!story || !isDraft(story)) throw new Relay.RelayError(`${change.storyId} cannot be allocated here.`);
          const member = change.assigneeId ? next.members.find((entry) => entry.id === change.assigneeId) : undefined;
          if (change.assigneeId && (!member || !member.skills.includes(story.skill))) {
            throw new Relay.RelayError(`${change.storyId} needs an engineer with ${story.skill}.`);
          }
          story.assigneeId = change.assigneeId;
          story.sprintId = change.sprintId;
          story.manual = change.manual;
        }
        label = `Sprint allocation applied (${command.assignments.filter((change) => change.manual).length} manager edits)`;
        break;
      }
      case 'assign-story':
        next = Relay.assignStory(next, command.storyId, command);
        label = `Moved ${command.storyId}`;
        break;
      case 'plan-requirement':
        next = Relay.planRequirement(next, calendar, command.requirementId, command);
        label = `Roadmap updated for ${command.requirementId}`;
        break;
      case 'apply-scenario': {
        const result = Relay.simulateLeave(next, calendar, command, { includeManual: command.includeManual });
        next = command.mode === 'leave' ? result.withLeave : result.recovery;
        label = command.mode === 'leave' ? 'Simulated leave applied' : 'Leave and recovery plan applied';
        break;
      }
      case 'approve':
        next = Relay.approve(next, calendar);
        label = 'Plan approved by module manager';
        keepStage = true;
        break;
      case 'publish': {
        const result = Relay.publish(next, calendar);
        await this.jira.publish(teamId, result.published);
        next = result.workspace;
        label = `Approved plan published to ${this.jira.name === 'mock' ? 'mock ' : ''}Jira (${result.published.length} stories)`;
        keepStage = true;
        break;
      }
      case 'sync-jira': {
        const story = next.stories.find((entry) => entry.id === command.storyId);
        const sprint = calendar.sprints.find((entry) => entry.id === (story?.jiraSprintId ?? story?.sprintId));
        if (story && sprint && sprint.start > next.asOf && (command.logged > 0 || command.status !== 'To do')) {
          throw new Relay.RelayError(
            `${command.storyId} is in ${sprint.name}, which starts ${sprint.start}. A future sprint cannot contain ${command.status} work or logged hours.`
          );
        }
        next = Relay.syncExecution(next, command.storyId, command);
        label = `Jira refresh: ${command.storyId} → ${command.status}`;
        break;
      }
      case 'save-member': {
        const input = command.member;
        const skills = input.skills.map((skill) => skill.trim()).filter(Boolean);
        if (
          !input.name.trim() ||
          !input.role.trim() ||
          !Number.isFinite(input.work) ||
          input.work < 1 ||
          input.work > 12 ||
          input.work * 2 !== Math.round(input.work * 2) ||
          !skills.length
        ) {
          throw new Relay.RelayError('Complete name, role, daily hours (1–12, in half hours) and at least one skill.');
        }
        const weekdays = input.weekdays === undefined ? undefined : validWeekdays(input.weekdays);
        if (input.location && !calendar.locations?.[input.location])
          throw new Relay.RelayError('Choose a known location calendar.');
        const pattern = {
          ...(input.weekdays !== undefined ? { weekdays: weekdays ?? undefined } : {}),
          ...(input.location !== undefined ? { location: input.location ?? undefined } : {})
        };
        const existing = input.id ? next.members.find((member) => member.id === input.id) : undefined;
        if (existing?.loanOnly || Object.keys(existing?.lentDays ?? {}).length) {
          throw new Relay.RelayError('Manage time-bounded loan capacity in the Capacity exchange.');
        }
        if (existing) {
          const lost = next.stories.filter(
            (story) => story.assigneeId === existing.id && story.status !== 'Closed' && !skills.includes(story.skill)
          );
          if (lost.length)
            throw new Relay.RelayError(
              `${existing.name} still owns ${lost.map((story) => story.id).join(', ')} needing skills you removed.`
            );
          Object.assign(existing, {
            name: input.name.trim(),
            role: input.role.trim(),
            work: input.work,
            skills,
            ...pattern
          });
          label = `Planning profile saved · ${existing.name}`;
        } else {
          const id = `${teamId}-m${next.members.length + 1}-${now.slice(11, 19).replace(/:/g, '')}`;
          next.members.push({
            id,
            name: input.name.trim(),
            role: input.role.trim(),
            work: input.work,
            skills,
            leave: [],
            color: '#657cbb',
            ...pattern
          });
          label = `Planning member added · ${input.name.trim()}`;
        }
        break;
      }
      case 'remove-member': {
        const member = next.members.find((entry) => entry.id === command.memberId);
        if (!member) throw new Relay.RelayError('Member not found.');
        if (member.loanOnly || Object.keys(member.lentDays ?? {}).length)
          throw new Relay.RelayError('End the loan in the Capacity exchange first.');
        if (next.stories.some((story) => story.assigneeId === member.id || story.jiraAssigneeId === member.id)) {
          throw new Relay.RelayError('Reassign this member’s work before removal.');
        }
        next.members = next.members.filter((entry) => entry.id !== member.id);
        label = `Planning member removed · ${member.name}`;
        break;
      }
      case 'add-leave': {
        const member = next.members.find((entry) => entry.id === command.memberId);
        if (!member || member.loanOnly) throw new Relay.RelayError('Choose a team member.');
        if (Object.keys(member.lentDays ?? {}).length)
          throw new Relay.RelayError('Leave during a loan must be agreed in the Capacity exchange.');
        if (
          !command.start ||
          !command.end ||
          command.end < command.start ||
          !Relay.workingDates(command.start, command.end, [], [1, 2, 3, 4, 5, 6, 7]).some((day) =>
            Relay.isWorkingDay(calendar, next, member, day)
          )
        ) {
          throw new Relay.RelayError('Select an interval that includes at least one of this person’s working days.');
        }
        member.leave.push({ start: command.start, end: command.end, reason: command.reason });
        label = `Leave added · ${member.name}`;
        break;
      }
      case 'remove-leave': {
        const member = next.members.find((entry) => entry.id === command.memberId);
        if (!member || !member.leave[command.index]) throw new Relay.RelayError('Leave entry not found.');
        member.leave.splice(command.index, 1);
        label = `Leave removed · ${member.name}`;
        break;
      }
      case 'set-reserve':
        if (!Number.isInteger(command.reserve) || command.reserve < 0 || command.reserve > 75)
          throw new Relay.RelayError('Enter a reserve between 0 and 75%.');
        if (next.members.some((member) => Object.keys(member.lentDays ?? {}).length)) {
          throw new Relay.RelayError('Reserve changes require review of confirmed outgoing loans.');
        }
        next.reserve = command.reserve;
        label = `Support reserve set to ${command.reserve}%`;
        break;
      case 'set-team-calendar': {
        const weekdays = validWeekdays(command.workingWeekdays);
        if (!calendar.locations?.[command.location]) throw new Relay.RelayError('Choose a known location calendar.');
        if (
          !Number.isFinite(command.hoursPerDay) ||
          command.hoursPerDay < 1 ||
          command.hoursPerDay > 12 ||
          command.hoursPerDay * 2 !== Math.round(command.hoursPerDay * 2)
        ) {
          throw new Relay.RelayError('Enter daily hours between 1 and 12, in half hours.');
        }
        if (!weekdays) throw new Relay.RelayError('Choose at least one working day.');
        if (next.members.some((member) => Object.keys(member.lentDays ?? {}).length)) {
          throw new Relay.RelayError('Working-time changes require review of confirmed outgoing loans.');
        }
        const previousHours = next.calendar?.hoursPerDay ?? Relay.DEFAULT_HOURS_PER_DAY;
        // People on the team's standard day follow the new standard; part-time hours stay as set.
        for (const member of next.members)
          if (!member.loanOnly && member.work === previousHours) member.work = command.hoursPerDay;
        next.calendar = { location: command.location, hoursPerDay: command.hoursPerDay, workingWeekdays: weekdays };
        label = `Working time set · ${calendar.locations[command.location].name} · ${command.hoursPerDay}h · ${weekdayLabel(weekdays)}`;
        break;
      }
      case 'set-goal':
        if (!command.goal.trim()) throw new Relay.RelayError('Enter a sprint goal.');
        next.goal = command.goal.trim();
        label = 'Sprint goal updated';
        break;
    }
    if (!keepStage) next.stage = 'Draft';
    next = Relay.withHistory(next, label, now, name);
    const saved = await this.options.store.save({
      actor: actor.userId,
      workspaces: { [teamId]: { state: next, expectedVersion: version } }
    });
    await this.options.audit?.append({
      teamId,
      actor: actor.userId,
      action: `relay.${command.kind}`,
      details: { label }
    });
    return { label, view: this.describeWorkspace(saved, saved.network.workspaces[teamId], actor) };
  }

  // ---------- Capacity exchange ----------

  async exchangeView(actor: RelayActor, sprintId: number) {
    return this.describeExchange(await this.snapshot(), actor, sprintId);
  }

  private describeExchange(snap: RelaySnapshot, actor: RelayActor, sprintId: number) {
    const { network } = snap;
    const calendar = this.calendar;
    const mask = this.masker(network, actor);
    const teams = network.teams.map((team) => {
      const metrics = Relay.metrics(network, calendar, team.id, sprintId);
      const ws = network.workspaces[team.id];
      return {
        ...team,
        canManage: this.canManage(actor, team.id),
        metrics: { ...metrics, loads: undefined },
        people: metrics.loads
          .map((load) => {
            const member = ws.members.find((entry) => entry.id === load.id);
            return member
              ? {
                  ...mask(team.id, member.id),
                  skills: member.skills,
                  cap: load.cap,
                  used: load.used,
                  free: load.cap - load.used,
                  visiting: Boolean(member.loanOnly)
                }
              : undefined;
          })
          .filter((entry): entry is NonNullable<typeof entry> => Boolean(entry))
      };
    });
    const requests = network.requests.map((request) => ({
      ...request,
      status: Relay.requestStatus(network, request),
      hours: Relay.requestHours(network, calendar, request),
      allocated: Relay.allocatedHours(network, request),
      active: Relay.activeCount(network, request),
      pending: Relay.pendingCount(network, request),
      canManage: this.canManage(actor, request.teamId)
    }));
    const describeLoanParty = (teamId: string, personId: string) => mask(teamId, personId);
    return {
      version: snap.versions.exchange,
      sprintId,
      sprints: Relay.sprints(calendar),
      teams,
      requests,
      proposals: network.proposals.map((proposal) => {
        const request = network.requests.find((entry) => entry.id === proposal.requestId);
        return {
          ...proposal,
          signature: undefined,
          recipientTeamId: request?.teamId,
          person: describeLoanParty(proposal.donorTeamId, proposal.personId),
          canApproveDonor: proposal.status === 'Requested' && this.canManage(actor, proposal.donorTeamId),
          canActivate:
            proposal.status === 'Donor approved' && Boolean(request && this.canManage(actor, request.teamId)),
          canCancel:
            (proposal.status === 'Requested' || proposal.status === 'Donor approved') &&
            (this.canManage(actor, proposal.donorTeamId) || Boolean(request && this.canManage(actor, request.teamId)))
        };
      }),
      loans: network.loans.map((loan) => ({
        ...loan,
        person: describeLoanParty(loan.donorTeamId, loan.personId),
        canReturn:
          loan.status === 'Active' &&
          (this.canManage(actor, loan.donorTeamId) || this.canManage(actor, loan.recipientTeamId)),
        canExtend: loan.status === 'Active' && this.canManage(actor, loan.donorTeamId)
      })),
      skillBalance: Relay.skillBalance(network, calendar, sprintId, [
        'Backend',
        'Frontend',
        'Java',
        'React',
        'Mobile',
        'QA'
      ])
    };
  }

  async exchangeMatches(actor: RelayActor, requestId: string) {
    const { network } = await this.snapshot();
    const request = network.requests.find((entry) => entry.id === requestId);
    if (!request) throw new Relay.RelayError('Request not found.');
    const mask = this.masker(network, actor);
    const lite = (forecasts: { id: string; end: string | null; status: string; count: number }[]) =>
      forecasts
        .filter((entry) => entry.count > 0)
        .map((entry) => ({ id: entry.id, end: entry.end, status: entry.status }));
    const total = (out: ScheduleOutput, sprintId: number, key: 'cap' | 'used') =>
      (out.utilization[sprintId] ?? []).reduce((sum, load) => sum + load[key], 0);
    return Relay.matches(network, this.calendar, request).map((match) => ({
      donorTeamId: match.donorTeamId,
      person: mask(match.donorTeamId, match.personId),
      personId: match.personId,
      consolidate: match.consolidate,
      hours: match.hours,
      moved: match.moved.map((move) => ({
        ...move,
        from: mask(match.donorTeamId, move.from).label,
        to: mask(match.donorTeamId, move.to).label
      })),
      beforeGap: match.beforeGap,
      afterGap: match.afterGap,
      utilized: match.utilized,
      transfer: this.calendar.sprints
        .filter((sprint) => sprint.id >= request.from && sprint.id <= request.to)
        .map((sprint) => ({
          sprintId: sprint.id,
          donorCap: [total(match.donorBefore, sprint.id, 'cap'), total(match.donorAfter, sprint.id, 'cap')],
          recipientCap: [total(match.recipientBefore, sprint.id, 'cap'), total(match.recipientAfter, sprint.id, 'cap')],
          donorUtil: [
            Math.round(
              (100 * total(match.donorBefore, sprint.id, 'used')) /
                Math.max(1, total(match.donorBefore, sprint.id, 'cap'))
            ),
            Math.round(
              (100 * total(match.donorAfter, sprint.id, 'used')) /
                Math.max(1, total(match.donorAfter, sprint.id, 'cap'))
            )
          ]
        })),
      donorForecasts: { before: lite(match.donorBefore.forecasts), after: lite(match.donorAfter.forecasts) },
      recipientForecasts: { before: lite(match.recipientBefore.forecasts), after: lite(match.recipientAfter.forecasts) }
    }));
  }

  async executeExchange(actor: RelayActor, command: ExchangeCommand, expectedVersion?: number) {
    const snap = await this.snapshot();
    const { network } = snap;
    if (expectedVersion !== undefined && expectedVersion !== snap.versions.exchange) throw new RelayConflictError();
    const calendar = this.calendar;
    const now = this.clock().toISOString();
    const requestTeam = (requestId: string) => network.requests.find((entry) => entry.id === requestId)?.teamId ?? '';
    const proposal =
      'proposalId' in command ? network.proposals.find((entry) => entry.id === command.proposalId) : undefined;
    const loan = 'loanId' in command ? network.loans.find((entry) => entry.id === command.loanId) : undefined;
    let next: Network;
    let label: string;
    let auditTeam: string;
    switch (command.kind) {
      case 'create-request':
        this.requireManage(actor, command.teamId);
        next = Relay.createRequest(network, calendar, {
          ...command,
          createdBy: this.actorName(actor, network, command.teamId)
        });
        label = `Posted ${command.count} × ${command.skill} request`;
        auditTeam = command.teamId;
        break;
      case 'withdraw-request':
        auditTeam = requestTeam(command.requestId);
        this.requireManage(actor, auditTeam);
        next = Relay.withdrawRequest(network, command.requestId);
        label = `Withdrew ${command.requestId}`;
        break;
      case 'propose': {
        auditTeam = requestTeam(command.requestId);
        if (!this.canManage(actor, auditTeam) && !this.canManage(actor, command.donorTeamId)) {
          throw new RelayAccessError('Only the requesting or lending team’s manager can propose a loan.');
        }
        next = Relay.propose(network, calendar, command, this.actorName(actor, network, auditTeam), now);
        label = `Loan proposed for ${command.requestId}`;
        break;
      }
      case 'approve-donor':
      case 'decline': {
        if (!proposal) throw new Relay.RelayError('Proposal not found.');
        auditTeam = proposal.donorTeamId;
        this.requireManage(actor, auditTeam);
        const who = this.actorName(actor, network, auditTeam);
        next =
          command.kind === 'approve-donor'
            ? Relay.approveAsDonor(network, calendar, proposal.id, who, now)
            : Relay.decline(network, proposal.id, who, now);
        label = `${command.kind === 'approve-donor' ? 'Approved' : 'Declined'} ${proposal.id}`;
        break;
      }
      case 'activate':
        if (!proposal) throw new Relay.RelayError('Proposal not found.');
        auditTeam = requestTeam(proposal.requestId);
        this.requireManage(actor, auditTeam);
        next = Relay.activate(network, calendar, proposal.id, this.actorName(actor, network, auditTeam), now);
        label = `Loan ${proposal.id} active`;
        break;
      case 'cancel':
        if (!proposal) throw new Relay.RelayError('Proposal not found.');
        auditTeam = this.canManage(actor, proposal.donorTeamId)
          ? proposal.donorTeamId
          : requestTeam(proposal.requestId);
        this.requireManage(actor, auditTeam);
        next = Relay.cancelProposal(network, proposal.id, this.actorName(actor, network, auditTeam), now);
        label = `Cancelled ${proposal.id}`;
        break;
      case 'return-loan':
        if (!loan) throw new Relay.RelayError('Loan not found.');
        auditTeam = this.canManage(actor, loan.donorTeamId) ? loan.donorTeamId : loan.recipientTeamId;
        this.requireManage(actor, auditTeam);
        next = Relay.returnLoan(
          network,
          loan.id,
          command.effectiveDate ?? network.workspaces[loan.recipientTeamId].asOf,
          this.actorName(actor, network, auditTeam),
          now
        );
        label = `Loan ${loan.id} returned`;
        break;
      case 'extend-loan':
        if (!loan) throw new Relay.RelayError('Loan not found.');
        auditTeam = loan.donorTeamId;
        this.requireManage(actor, auditTeam);
        next = Relay.extendLoan(
          network,
          calendar,
          loan.id,
          command.toSprint,
          this.actorName(actor, network, auditTeam),
          now
        );
        label = `Loan ${loan.id} extended to Sprint ${command.toSprint}`;
        break;
    }
    const changedTeams = Object.keys(next.workspaces).filter(
      (teamId) => JSON.stringify(next.workspaces[teamId]) !== JSON.stringify(network.workspaces[teamId])
    );
    const workspaces = Object.fromEntries(
      changedTeams.map((teamId) => [
        teamId,
        {
          state: Relay.withHistory(
            next.workspaces[teamId],
            `Capacity exchange: ${label}`,
            now,
            this.actorName(actor, network, auditTeam)
          ),
          expectedVersion: snap.versions.workspaces[teamId] ?? 0
        }
      ])
    );
    const { workspaces: _ignored, ...exchange } = next;
    void _ignored;
    await this.options.store.save({
      actor: actor.userId,
      exchange: { state: exchange, expectedVersion: snap.versions.exchange },
      workspaces
    });
    await this.options.audit?.append({
      teamId: auditTeam,
      actor: actor.userId,
      action: `relay.exchange.${command.kind}`,
      details: { label }
    });
    return { label };
  }

  /** Other teams see a role and alias until the owning manager has approved a loan involving the viewer's team. */
  private masker(network: Network, actor: RelayActor) {
    return (teamId: string, personId: string) => {
      const team = network.teams.find((entry) => entry.id === teamId);
      const ws = network.workspaces[teamId];
      const member = ws?.members.find((entry) => entry.id === personId);
      const index = ws ? ws.members.findIndex((entry) => entry.id === personId) + 1 : 0;
      const alias = `${team?.initials ?? 'XX'}-${String(index).padStart(2, '0')}`;
      const shared = network.proposals.some((proposal) => {
        if (proposal.donorTeamId !== teamId || proposal.personId !== personId) return false;
        if (proposal.status !== 'Donor approved' && proposal.status !== 'Active') return false;
        const recipient = network.requests.find((request) => request.id === proposal.requestId)?.teamId;
        return Boolean(recipient && this.canRead(actor, recipient));
      });
      const visible = this.canRead(actor, teamId) || shared;
      return {
        id: personId,
        teamId,
        alias,
        name: visible ? (member?.name ?? alias) : null,
        label: visible ? (member?.name ?? alias) : `${alias} · ${member?.role ?? 'Engineer'}`,
        role: member?.role ?? 'Engineer',
        color: team?.color ?? '#657cbb'
      };
    };
  }
}

function compactSchedule(out: ScheduleOutput) {
  const result = Object.fromEntries(
    Object.entries(out.result).map(([id, entry]) => [
      id,
      entry.ok
        ? {
            ok: true,
            closed: Boolean(entry.closed),
            person: entry.person,
            startDate: entry.startDate,
            endDate: entry.endDate,
            startSprint: entry.startSprint,
            endSprint: entry.endSprint,
            driver: entry.driver ?? null,
            hoursBySprint: entry.slots.reduce<Record<string, number>>((acc, slot) => {
              const key = String(out.days[slot.i].sprint ?? 'later');
              acc[key] = (acc[key] ?? 0) + slot.h;
              return acc;
            }, {})
          }
        : { ok: false, reason: entry.reason }
    ])
  );
  return { result, issues: out.issues, utilization: out.utilization, forecasts: out.forecasts };
}

function hasCycle(stories: Story[]): boolean {
  const deps = new Map(stories.map((story) => [story.id, story.dependsOn]));
  const visiting = new Set<string>();
  const done = new Set<string>();
  const visit = (id: string): boolean => {
    if (done.has(id)) return false;
    if (visiting.has(id)) return true;
    visiting.add(id);
    const cyclic = (deps.get(id) ?? []).some(visit);
    visiting.delete(id);
    done.add(id);
    return cyclic;
  };
  return stories.some((story) => visit(story.id));
}

/** Rejects malformed AI output: unknown skills, bad estimates, unknown or cyclic dependencies. */
export function validateBreakdown(stories: Relay.BreakdownStory[], skills: string[]): Relay.BreakdownStory[] {
  if (!Array.isArray(stories) || stories.length < 1 || stories.length > 15)
    throw new Error('Breakdown must have 1–15 stories.');
  const keys = new Set(stories.map((story) => story.key));
  if (keys.size !== stories.length) throw new Error('Duplicate story keys.');
  for (const story of stories) {
    if (!story.title?.trim() || !Number.isFinite(story.estimate) || story.estimate < 1 || story.estimate > 80)
      throw new Error('Invalid story.');
    if (!skills.includes(story.skill) && story.skill !== 'QA') throw new Error(`Unknown skill ${story.skill}.`);
    if (story.dependsOn.some((dep) => !keys.has(dep) || dep === story.key)) throw new Error('Unknown dependency.');
  }
  const asStories = stories.map((story) => ({ id: story.key, dependsOn: story.dependsOn }) as Story);
  if (hasCycle(asStories)) throw new Error('Cyclic dependencies.');
  return stories;
}
