import { describe, expect, it } from 'vitest';
import { createRelayCalendar, createRelayNetwork, relayCalendar as calendar } from '@planner/fixtures';
import { Relay } from '../src/index.js';

const network = () => createRelayNetwork();
const phoenix = () => network().workspaces.phoenix;
const withDrafts = (ws = phoenix()) => {
  const req = ws.requirements.find((entry) => entry.id === 'AHA-101') as Relay.Requirement;
  const drafts = Relay.toDraftStories(
    req,
    Relay.deterministicBreakdown(req),
    new Set(ws.stories.map((story) => story.id))
  );
  return { ...ws, stories: [...ws.stories, ...drafts] };
};
const forecast = (ws: Relay.Workspace, id = 'AHA-101') =>
  Relay.schedule(ws, calendar).forecasts.find((entry) => entry.id === id);
const AT = '2026-12-10T10:00:00Z';

describe('relay planning engine (parity with the Relay reference)', () => {
  it('anchors the live demo sprint to the supplied date without moving public holidays', () => {
    const live = createRelayCalendar('2026-11-27');
    const net = createRelayNetwork('2026-11-27');
    expect(live.sprints.map((sprint) => [sprint.id, sprint.start, sprint.end])).toEqual([
      [43, '2026-11-27', '2026-12-10'],
      [44, '2026-12-11', '2026-12-24'],
      [45, '2026-12-25', '2027-01-07']
    ]);
    expect(live.holidays).toEqual(['2026-12-25', '2027-01-01']);
    expect(net.workspaces.phoenix.asOf).toBe('2026-11-27');
    expect(net.workspaces.phoenix.stories.find((story) => story.id === 'API-312')).toMatchObject({
      status: 'Closed',
      closedOn: '2026-11-27'
    });
    const out = Relay.schedule(net.workspaces.phoenix, live);
    expect(Relay.sprintTotals(net.workspaces.phoenix, out, 43)).toEqual({ cap: 360, used: 132 });
  });
  it('computes reserve-adjusted capacity and the Jira snapshot', () => {
    const ws = phoenix();
    const out = Relay.schedule(ws, calendar);
    expect(Relay.sprintTotals(ws, out, 43)).toEqual({ cap: 360, used: 132 });
    const progress = Relay.progress(ws, 43);
    expect([progress.total, progress.closed, progress.remaining]).toEqual([8, 1, 144]);
    expect(Relay.carryover(ws, calendar, 43).reduce((sum, row) => sum + row.carry, 0)).toBe(12);
  });

  it('breaks AHA-101 into 8 stories / 160 h and plans it for 11 Jan against 15 Jan', () => {
    const ws = withDrafts();
    const drafts = ws.stories.filter((story) => story.requirementId === 'AHA-101');
    expect([drafts.length, drafts.reduce((sum, story) => sum + story.estimate, 0)]).toEqual([8, 160]);
    expect(forecast(ws)?.status).toBe('Needs planning');
    const planned = Relay.autoPlan(ws, calendar);
    expect(forecast(planned)).toMatchObject({ status: 'On track', end: '2027-01-11' });
    expect(Relay.canApprove(planned, calendar)).toBe(true);
  });

  it('counts sprint scope separately from the release (8 in Jira + 8 drafts)', () => {
    const planned = Relay.autoPlan(withDrafts(), calendar);
    const scope = Relay.sprintScope(planned, Relay.schedule(planned, calendar), 43);
    expect(scope.inJira).toHaveLength(8);
    expect(scope.drafts.length).toBeGreaterThan(0);
    expect(planned.stories).toHaveLength(16);
    expect(Relay.progress(planned, 43)).toMatchObject({
      total: 8,
      draftsInSprint: scope.drafts.filter((story) => story.sprintId === 43).length
    });
  });

  it('simulates leave on any plan, reports lost hours in the right sprint and checks every requirement', () => {
    const planned = Relay.autoPlan(withDrafts(), calendar);
    const s43 = Relay.simulateLeave(planned, calendar, { memberId: 'priya', start: '2026-12-10', end: '2026-12-16' });
    expect(s43.lostBySprint).toEqual([{ sprintId: 43, hours: 30 }]);
    expect(s43.impact.find((entry) => entry.id === 'AHA-101')).toMatchObject({
      withLeave: { status: 'At risk', end: '2027-01-18' },
      recovery: { status: 'On track', end: '2027-01-12' }
    });
    expect(s43.impact.map((entry) => entry.id)).toContain('AHA-104');
    expect(s43.restores).toBe(true);

    const s44 = Relay.simulateLeave(planned, calendar, { memberId: 'priya', start: '2026-12-24', end: '2026-12-31' });
    expect(s44.lostBySprint).toEqual([{ sprintId: 44, hours: 30 }]);

    const committedOnly = Relay.simulateLeave(phoenix(), calendar, {
      memberId: 'priya',
      start: '2026-12-10',
      end: '2026-12-16'
    });
    expect(committedOnly.impact.length).toBeGreaterThan(0);
    expect(committedOnly.notes.join(' ')).toMatch(/No draft work/);
  });

  it('keeps manual allocations through recovery unless the manager allows re-allocation', () => {
    const planned = Relay.autoPlan(withDrafts(), calendar);
    const manual = Relay.assignStory(planned, 'MOB-206', { assigneeId: 'maya' });
    const kept = Relay.simulateLeave(manual, calendar, { memberId: 'priya', start: '2026-12-10', end: '2026-12-16' });
    expect(kept.recovery.stories.find((story) => story.id === 'MOB-206')?.assigneeId).toBe('maya');
    const reallocated = Relay.simulateLeave(
      manual,
      calendar,
      { memberId: 'priya', start: '2026-12-10', end: '2026-12-16' },
      { includeManual: true }
    );
    expect(reallocated.recovery.stories.find((story) => story.id === 'MOB-206')?.manual).toBeFalsy();
    expect(() => Relay.assignStory(planned, 'MOB-206', { assigneeId: 'neha' })).toThrow(/Mobile/);
  });

  it('lets the manager choose start and target sprints per requirement on the roadmap', () => {
    const ws = withDrafts();
    const moved = Relay.planRequirement(ws, calendar, 'AHA-101', { startSprint: 44, targetSprint: 45 });
    expect(moved.requirements.find((req) => req.id === 'AHA-101')).toMatchObject({
      startSprint: 44,
      targetSprint: 45,
      target: '2027-01-20'
    });
    const planned = Relay.autoPlan(moved, calendar);
    const row = Relay.roadmap(planned, calendar).find((entry) => entry.requirement.id === 'AHA-101');
    expect(row?.hoursBySprint[43]).toBe(0);
    // Starting a sprint later leaves too little qualified capacity before the calendar ends.
    expect(row?.forecast?.status).toBe('Needs planning');
    const onTime = Relay.autoPlan(
      Relay.planRequirement(ws, calendar, 'AHA-101', { startSprint: 43, targetSprint: 45 }),
      calendar
    );
    expect(Relay.roadmap(onTime, calendar).find((entry) => entry.requirement.id === 'AHA-101')?.forecast).toMatchObject(
      { status: 'On track' }
    );
    expect(() => Relay.planRequirement(ws, calendar, 'AHA-101', { startSprint: 45, targetSprint: 43 })).toThrow();
  });

  it('explains why each story starts when it does', () => {
    const planned = Relay.autoPlan(withDrafts(), calendar);
    const out = Relay.schedule(planned, calendar);
    const drivers = planned.stories
      .filter((story) => story.requirementId === 'AHA-101')
      .map((story) => out.result[story.id])
      .map((entry) => (entry?.ok ? entry.driver?.kind : undefined));
    expect(drivers).toContain('dependency');
    expect(drivers.every(Boolean)).toBe(true);
  });

  it('approves and publishes only a valid plan, warning about stories that span sprints', () => {
    const planned = Relay.autoPlan(withDrafts(), calendar);
    expect(() => Relay.publish(planned, calendar)).toThrow();
    const approved = Relay.approve(planned, calendar);
    const { workspace, published } = Relay.publish(approved, calendar);
    expect(published).toHaveLength(8);
    expect(workspace.stage).toBe('Published');
    expect(Relay.progress(workspace, 43).total).toBeGreaterThan(8);
    const warnings = Relay.review(planned, calendar).filter((item) => item.level === 'warning');
    expect(warnings.every((item) => /Spans/.test(item.message))).toBe(true);
  });

  it('generates a breakdown for any requirement, not only AHA-101', () => {
    const req = phoenix().requirements.find((entry) => entry.id === 'AHA-103') as Relay.Requirement;
    const stories = Relay.toDraftStories(
      req,
      Relay.deterministicBreakdown(req),
      new Set(phoenix().stories.map((story) => story.id))
    );
    expect(stories[0].id).toBe('CAP-424');
    expect(stories.map((story) => story.skill)).toContain('QA');
    expect(stories.at(-1)?.dependsOn.length).toBeGreaterThan(0);
  });
});

describe('relay capacity exchange', () => {
  it('matches requests directly first, then by consolidating draft work (parity)', () => {
    const net = network();
    const found = (id: string) =>
      Relay.matches(net, calendar, net.requests.find((request) => request.id === id) as Relay.ResourceRequest).map(
        (entry) => `${entry.donorTeamId}/${entry.personId}${entry.consolidate ? '*' : ''}`
      );
    expect(found('REQ-101')).toEqual(['orion/orion-4', 'orion/orion-5', 'atlas/atlas-4*', 'atlas/atlas-5*']);
    expect(found('REQ-103')).toEqual(['atlas/atlas-4*', 'atlas/atlas-5*']);
  });

  it('runs the two-manager loan lifecycle and recalculates both teams', () => {
    let net = network();
    const request = net.requests[0];
    const match = Relay.matches(net, calendar, request)[0];
    const before = Relay.metrics(net, calendar, 'nova', 45).gap;
    net = Relay.propose(
      net,
      calendar,
      {
        requestId: request.id,
        donorTeamId: match.donorTeamId,
        personId: match.personId,
        consolidate: match.consolidate
      },
      'Farah Siddiqui',
      AT
    );
    const id = net.proposals[0].id;
    expect(() => Relay.activate(net, calendar, id, 'Farah Siddiqui', AT)).toThrow(/Lending manager/);
    net = Relay.approveAsDonor(net, calendar, id, 'Rhea Malhotra', AT);
    net = Relay.activate(net, calendar, id, 'Farah Siddiqui', AT);
    expect(Relay.requestStatus(net, request)).toBe('Filled');
    expect(Relay.metrics(net, calendar, 'nova', 45).gap).toBeLessThan(before);
    expect(net.proposals[0].timeline).toHaveLength(3);
  });

  it('returns a loan early and extends one when the lender stays protected', () => {
    let net = network();
    const request = net.requests[0];
    const match = Relay.matches(net, calendar, request)[0];
    net = Relay.propose(
      net,
      calendar,
      { requestId: request.id, donorTeamId: match.donorTeamId, personId: match.personId, consolidate: false },
      'nova',
      AT
    );
    const id = net.proposals[0].id;
    net = Relay.activate(Relay.approveAsDonor(net, calendar, id, 'orion', AT), calendar, id, 'nova', AT);
    const returned = Relay.returnLoan(net, id, '2027-01-04', 'nova', AT);
    const loan = returned.loans[0];
    expect(loan.status).toBe('Returned');
    expect(Object.keys(loan.dayHours).every((day) => day < '2027-01-04')).toBe(true);
    const home = returned.workspaces.orion.members.find((member) => member.id === match.personId);
    expect(Object.keys(home?.lentDays ?? {}).every((day) => day < '2027-01-04')).toBe(true);
    expect(Relay.requestStatus(returned, request)).toBe('Open');
    expect(() => Relay.extendLoan(net, calendar, id, 44, 'orion', AT)).toThrow(/later sprint/);
  });

  it('declines and cancels proposals, and validates new requests', () => {
    let net = network();
    const request = net.requests[2];
    const match = Relay.matches(net, calendar, request)[0];
    net = Relay.propose(
      net,
      calendar,
      {
        requestId: request.id,
        donorTeamId: match.donorTeamId,
        personId: match.personId,
        consolidate: match.consolidate
      },
      'vega',
      AT
    );
    net = Relay.decline(net, net.proposals[0].id, 'atlas', AT);
    expect(net.proposals[0].status).toBe('Declined');
    expect(() =>
      Relay.createRequest(net, calendar, {
        teamId: 'phoenix',
        skill: 'Cobol',
        count: 1,
        pct: 100,
        from: 44,
        to: 45,
        priority: 'P1',
        reason: 'x'
      })
    ).toThrow();
    const created = Relay.createRequest(net, calendar, {
      teamId: 'phoenix',
      skill: 'Mobile',
      count: 1,
      pct: 50,
      from: 44,
      to: 44,
      priority: 'P2',
      reason: 'Offline mode'
    });
    expect(created.requests[0]).toMatchObject({ teamId: 'phoenix', skill: 'Mobile' });
  });

  it('reports skill balance per sprint', () => {
    const balance = Relay.skillBalance(network(), calendar, 45, ['Backend', 'Java']);
    expect(balance.find((row) => row.skill === 'Backend')?.requested).toBeGreaterThan(0);
  });

  it('sizes a loan from the lent engineer’s real productive day, never a fixed 6 h', () => {
    const net = network();
    const ws = net.workspaces.orion;
    const lender = ws.members.find((member) => member.id === 'orion-4') as Relay.Member;
    lender.work = 7;
    const request = net.requests[0];
    const match = Relay.assess(net, calendar, request.id, 'orion', 'orion-4');
    // 7 h × (1 − 25%) = 5.25 h, rounded to 5.5 h per working day; nothing on India's holidays (25 Dec, 1 Jan).
    expect(Object.values(match?.dayHours ?? {})).toSatisfy(
      (hours: number[]) => hours.length > 0 && hours.every((value) => value === 5.5)
    );
    expect(match?.dayHours['2026-12-25']).toBeUndefined();
    expect(match?.dayHours['2026-12-28']).toBe(5.5);
    const loaned = Relay.activate(
      Relay.approveAsDonor(
        Relay.propose(
          net,
          calendar,
          { requestId: request.id, donorTeamId: 'orion', personId: 'orion-4', consolidate: false },
          'nova',
          AT
        ),
        calendar,
        `LOAN-${net.next}`,
        'orion',
        AT
      ),
      calendar,
      `LOAN-${net.next}`,
      'nova',
      AT
    );
    const total = (n: Relay.Network, sprintId: number) =>
      ['orion', 'nova'].reduce(
        (sum, id) =>
          sum + Relay.sprintTotals(n.workspaces[id], Relay.schedule(n.workspaces[id], calendar), sprintId).cap,
        0
      );
    // Hours move between the two teams; the network total is unchanged.
    expect(total(loaned, 44)).toBe(total(net, 44));
    expect(loaned.loans[0].hours).toBe(Object.values(match?.dayHours ?? {}).reduce((sum, value) => sum + value, 0));
  });
});

describe('relay shared capacity calculation', () => {
  it('rounds productive hours to the nearest half hour', () => {
    expect(Relay.productiveHours({ work: 8 }, { reserve: 25 })).toBe(6);
    expect(Relay.productiveHours({ work: 7 }, { reserve: 20 })).toBe(5.5);
    expect(Relay.productiveHours({ work: 7.5 }, { reserve: 20 })).toBe(6);
  });

  it('gives a part-time engineer hours only on their working days', () => {
    const atlas = network().workspaces.atlas;
    const partTime = atlas.members.find((member) => member.id === 'atlas-10') as Relay.Member;
    expect(Relay.capacity(calendar, atlas, partTime, '2026-12-10')).toBe(4.5);
    expect(Relay.capacity(calendar, atlas, partTime, '2026-12-11')).toBe(0);
    expect(Relay.capacity(calendar, atlas, partTime, '2026-12-12')).toBe(0);
    const load = Relay.schedule(atlas, calendar).utilization[43].find((entry) => entry.id === 'atlas-10');
    // Thu 10, Mon 14 – Thu 17, Mon 21 – Wed 23 Dec: 8 Mon–Thu days × 4.5 h.
    expect(load?.cap).toBe(36);
  });

  it('applies each location’s public holidays only to people in that location', () => {
    const net = network();
    const nova = net.workspaces.nova;
    const orion = net.workspaces.orion;
    // 28 Dec is a UK bank holiday in the seed calendar, not an India holiday.
    expect(Relay.capacity(calendar, nova, nova.members[0], '2026-12-28')).toBe(0);
    expect(Relay.capacity(calendar, orion, orion.members[0], '2026-12-28')).toBe(6);
    const londoner = { ...orion.members[0], location: 'UK' };
    expect(Relay.capacity(calendar, orion, londoner, '2026-12-28')).toBe(0);
    expect(Relay.teamWorkingDates(calendar, nova, '2026-12-24', '2027-01-06')).toHaveLength(7);
  });

  it('honours a team working week other than Monday to Friday', () => {
    const ws = {
      ...phoenix(),
      calendar: { location: 'IN', hoursPerDay: 8, workingWeekdays: [1, 2, 3, 4] as Relay.Weekday[] }
    };
    const friday = Relay.capacity(calendar, ws, ws.members[0], '2026-12-11');
    expect(friday).toBe(0);
    expect(Relay.sprintTotals(ws, Relay.schedule(ws, calendar), 43).cap).toBe(6 * 6 * 8);
  });
});
