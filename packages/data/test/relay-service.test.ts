import { describe, expect, it } from 'vitest';
import { createRelayNetwork, relayCalendar } from '@planner/fixtures';
import {
  MemoryAuditLog,
  MemoryRelayStore,
  RelayAccessError,
  RelayConflictError,
  RelayService,
  type BreakdownProvider,
  type RelayActor
} from '../src/index.js';

const manager = (teamId: string): RelayActor => ({ userId: `${teamId}-lead`, roles: ['MANAGER'], teamIds: [teamId] });
const program: RelayActor = { userId: 'program-lead', roles: ['PROGRAM'], teamIds: ['*'] };
const viewer: RelayActor = { userId: 'viewer', roles: ['VIEWER'], teamIds: ['phoenix'] };
const service = (breakdown?: BreakdownProvider) =>
  new RelayService({
    store: new MemoryRelayStore(),
    calendar: relayCalendar,
    seed: createRelayNetwork,
    audit: new MemoryAuditLog(),
    breakdown,
    clock: () => new Date('2026-12-10T10:00:00Z')
  });

describe('relay service', () => {
  it('moves the planning date forward with the calendar, never backwards', async () => {
    const at = (iso: string) =>
      new RelayService({
        store: new MemoryRelayStore(),
        calendar: relayCalendar,
        seed: createRelayNetwork,
        clock: () => new Date(`${iso}T10:00:00Z`)
      });
    const later = await at('2026-12-11').workspaceView(viewer, 'phoenix');
    expect(later.workspace.asOf).toBe('2026-12-11');
    // 6 people × 6 productive hours × 9 working days left (11, 14–18, 21–23 Dec).
    expect(later.perSprint[43].totals.cap).toBe(324);
    expect((await at('2026-11-27').workspaceView(viewer, 'phoenix')).workspace.asOf).toBe('2026-12-10');
  });

  it('lets a manager set the team’s location, hours and working week', async () => {
    const relay = service();
    await expect(
      relay.execute(viewer, 'phoenix', {
        kind: 'set-team-calendar',
        location: 'UK',
        hoursPerDay: 8,
        workingWeekdays: [1, 2, 3, 4, 5]
      })
    ).rejects.toBeInstanceOf(RelayAccessError);
    await expect(
      relay.execute(manager('phoenix'), 'phoenix', {
        kind: 'set-team-calendar',
        location: 'Mars',
        hoursPerDay: 8,
        workingWeekdays: [1, 2, 3, 4, 5]
      })
    ).rejects.toThrow('known location');
    const result = await relay.execute(manager('phoenix'), 'phoenix', {
      kind: 'set-team-calendar',
      location: 'UK',
      hoursPerDay: 7.5,
      workingWeekdays: [1, 2, 3, 4, 5]
    });
    expect(result.label).toBe('Working time set · United Kingdom · London · 7.5h · Mon–Fri');
    expect(result.view.teamCalendar).toMatchObject({ location: 'UK', hoursPerDay: 7.5, productiveHours: 5.5 });
    expect(result.view.workspace.members.every((member) => member.work === 7.5)).toBe(true);
    // 7.5 h × 75% = 5.625 h, rounded to 5.5 h; 28 Dec becomes a UK holiday in Sprint 44.
    expect(result.view.perSprint[43].totals.cap).toBe(6 * 5.5 * 10);
    expect(result.view.perSprint[44].workingDays).toBe(7);
  });

  it('saves a part-time pattern and location for one person', async () => {
    const relay = service();
    const result = await relay.execute(manager('phoenix'), 'phoenix', {
      kind: 'save-member',
      member: {
        id: 'neha',
        name: 'Neha Patil',
        role: 'QA engineer',
        work: 6,
        skills: ['QA'],
        weekdays: [1, 2, 3, 4],
        location: 'US'
      }
    });
    const neha = result.view.workspace.members.find((member) => member.id === 'neha');
    expect(neha).toMatchObject({ work: 6, weekdays: [1, 2, 3, 4], location: 'US' });
    const load = result.view.schedule.utilization[43].find((entry) => entry.id === 'neha');
    expect(load?.cap).toBe(8 * 4.5);
    await expect(
      relay.execute(manager('phoenix'), 'phoenix', {
        kind: 'add-leave',
        memberId: 'neha',
        start: '2026-12-11',
        end: '2026-12-11'
      })
    ).rejects.toThrow('working days');
  });

  it('enforces team access and manager-only changes', async () => {
    const relay = service();
    await expect(relay.workspaceView(manager('nova'), 'phoenix')).rejects.toBeInstanceOf(RelayAccessError);
    await expect(relay.execute(viewer, 'phoenix', { kind: 'set-goal', goal: 'x' })).rejects.toBeInstanceOf(
      RelayAccessError
    );
    const view = await relay.workspaceView(viewer, 'phoenix');
    expect(view.canManage).toBe(false);
    expect(view.perSprint[43].totals).toEqual({ cap: 360, used: 132 });
  });

  it('aggregates every team for the program role and keeps the portfolio read-only', async () => {
    const relay = service();
    const portfolio = await relay.programPortfolio(program, 43);
    const exchange = await relay.exchangeView(program, 43);

    expect(portfolio.scope).toBe('program');
    expect(portfolio.readOnly).toBe(true);
    expect(portfolio.providers).toEqual({ breakdown: 'deterministic', jira: 'mock' });
    expect(portfolio.teams.map((team) => team.id)).toEqual(['phoenix', 'orion', 'atlas', 'nova', 'vega']);
    expect(portfolio.teams.every((team) => team.canManage === false)).toBe(true);
    expect(portfolio.totals.capacity).toBe(exchange.teams.reduce((sum, team) => sum + team.metrics.cap, 0));
    expect(portfolio.totals.scheduled).toBe(exchange.teams.reduce((sum, team) => sum + team.metrics.used, 0));
    expect(portfolio.totals.unreserved).toBe(portfolio.totals.capacity - portfolio.totals.scheduled);
    expect(portfolio.teams.find((team) => team.id === 'phoenix')).toMatchObject({
      capacity: 360,
      scheduled: 132,
      canManage: false
    });
  });

  it('refuses program portfolio access to team roles and refuses Program mutations', async () => {
    const relay = service();
    await expect(relay.programPortfolio(manager('phoenix'), 43)).rejects.toBeInstanceOf(RelayAccessError);
    await expect(relay.programPortfolio(viewer, 43)).rejects.toBeInstanceOf(RelayAccessError);
    await expect(
      relay.execute(program, 'phoenix', { kind: 'set-goal', goal: 'Program cannot edit' })
    ).rejects.toBeInstanceOf(RelayAccessError);
    await expect(
      relay.executeExchange(program, {
        kind: 'create-request',
        teamId: 'phoenix',
        skill: 'QA',
        count: 1,
        pct: 100,
        from: 43,
        to: 43,
        priority: 'P1',
        reason: 'Program read-only'
      })
    ).rejects.toBeInstanceOf(RelayAccessError);
  });

  it('resets sandbox demo data only when allowDemoReset is enabled for a manager', async () => {
    const locked = service();
    await expect(locked.resetDemo(manager('phoenix'))).rejects.toBeInstanceOf(RelayAccessError);

    const sandbox = new RelayService({
      store: new MemoryRelayStore(),
      calendar: relayCalendar,
      seed: createRelayNetwork,
      audit: new MemoryAuditLog(),
      clock: () => new Date('2026-12-10T10:00:00Z'),
      allowDemoReset: true
    });
    await expect(sandbox.resetDemo(viewer)).rejects.toBeInstanceOf(RelayAccessError);
    await expect(sandbox.resetDemo(program)).rejects.toBeInstanceOf(RelayAccessError);

    await sandbox.execute(manager('phoenix'), 'phoenix', { kind: 'set-goal', goal: 'Modified during demo' });
    expect((await sandbox.workspaceView(manager('phoenix'), 'phoenix')).workspace.goal).toBe('Modified during demo');

    const result = await sandbox.resetDemo(manager('phoenix'));
    expect(result.label).toContain('reset');
    expect((await sandbox.workspaceView(manager('phoenix'), 'phoenix')).workspace.goal).toContain(
      'Deliver API validation'
    );
  });

  it('rejects closed, active or logged Jira work in a sprint that has not started', async () => {
    const relay = service();
    await expect(
      relay.execute(manager('orion'), 'orion', {
        kind: 'sync-jira',
        storyId: 'ORION-44-1-1',
        status: 'In progress',
        logged: 0,
        remaining: 48
      })
    ).rejects.toThrow('A future sprint cannot contain In progress work');
  });
  it('plans, lets the manager override the AI allocation, approves and publishes', async () => {
    const relay = service();
    const phoenix = manager('phoenix');
    const generated = await relay.execute(phoenix, 'phoenix', { kind: 'generate-breakdown', requirementId: 'AHA-101' });
    expect(generated.label).toMatch(/8 draft stories · 160h/);
    const preview = await relay.previewAllocation(phoenix, 'phoenix', [{ storyId: 'MOB-206', assigneeId: 'maya' }]);
    const edited = preview.assignments.find((row) => row.storyId === 'MOB-206');
    expect(edited).toMatchObject({ assigneeId: 'maya', manual: true });
    await relay.execute(phoenix, 'phoenix', {
      kind: 'apply-allocation',
      assignments: preview.assignments.map((row) => ({
        storyId: row.storyId,
        assigneeId: row.assigneeId,
        sprintId: row.sprintId,
        manual: row.manual
      }))
    });
    const approved = await relay.execute(phoenix, 'phoenix', { kind: 'approve' });
    expect(approved.view.workspace.stage).toBe('Approved');
    const published = await relay.execute(phoenix, 'phoenix', { kind: 'publish' });
    expect(published.view.workspace.stage).toBe('Published');
    expect(published.view.workspace.history[0].label).toMatch(/published to mock Jira \(8 stories\)/);
  });

  it('rejects stale writes', async () => {
    const relay = service();
    const view = await relay.workspaceView(manager('phoenix'), 'phoenix');
    await relay.execute(manager('phoenix'), 'phoenix', { kind: 'set-goal', goal: 'First' }, view.version);
    await expect(
      relay.execute(manager('phoenix'), 'phoenix', { kind: 'set-goal', goal: 'Second' }, view.version)
    ).rejects.toBeInstanceOf(RelayConflictError);
  });

  it('falls back to the deterministic breakdown when AI output is invalid', async () => {
    const broken: BreakdownProvider = {
      name: 'foundry',
      breakdown: async () => [
        { key: '01', title: 'Bad', estimate: 999, skill: 'Cobol', dependsOn: ['02'], acceptance: '' }
      ]
    };
    const result = await service(broken).execute(manager('phoenix'), 'phoenix', {
      kind: 'generate-breakdown',
      requirementId: 'AHA-101'
    });
    expect(result.label).toMatch(/AI output rejected/);
  });

  it('masks lent engineers until the lending manager approves, then activates with both managers', async () => {
    const relay = service();
    const nova = manager('nova');
    const orion = manager('orion');
    const [match] = await relay.exchangeMatches(nova, 'REQ-101');
    expect(match.person.name).toBeNull();
    expect(match.person.label).toMatch(/^OR-04 · Backend engineer$/);
    await relay.executeExchange(nova, {
      kind: 'propose',
      requestId: 'REQ-101',
      donorTeamId: match.donorTeamId,
      personId: match.personId,
      consolidate: match.consolidate
    });
    let view = await relay.exchangeView(nova, 45);
    const proposal = view.proposals[0];
    expect(proposal.canApproveDonor).toBe(false);
    await expect(
      relay.executeExchange(nova, { kind: 'approve-donor', proposalId: proposal.id })
    ).rejects.toBeInstanceOf(RelayAccessError);
    await relay.executeExchange(orion, { kind: 'approve-donor', proposalId: proposal.id });
    view = await relay.exchangeView(nova, 45);
    expect(view.proposals[0].person.name).toBe('Meera Iyer');
    await relay.executeExchange(nova, { kind: 'activate', proposalId: proposal.id });
    view = await relay.exchangeView(nova, 45);
    expect(view.requests.find((request) => request.id === 'REQ-101')?.status).toBe('Filled');
    expect((await relay.workspaceView(nova, 'nova')).workspace.history[0].label).toMatch(/Capacity exchange/);
    expect((await relay.exchangeView(manager('vega'), 45)).proposals[0].person.name).toBeNull();
  });
});
