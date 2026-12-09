import { describe, expect, it } from 'vitest';
import { createRelayNetwork, relayCalendar } from '@planner/fixtures';
import { MemoryAuditLog, MemoryRelayStore, RelayAccessError, RelayService, type RelayActor } from '../src/index.js';

const manager = (teamId: string): RelayActor => ({ userId: `${teamId}-lead`, roles: ['MANAGER'], teamIds: [teamId] });
const program: RelayActor = { userId: 'program-lead', roles: ['PROGRAM'], teamIds: ['*'] };

const demoService = () =>
  new RelayService({
    store: new MemoryRelayStore(),
    calendar: relayCalendar,
    seed: createRelayNetwork,
    audit: new MemoryAuditLog(),
    clock: () => new Date('2026-12-10T10:00:00Z')
  });

describe('board demo truth contract (2026-12-10 sprint start)', () => {
  it('reproduces Pillar 1: Phoenix Feasible -> AHA-101 11 Jan -> Priya leave 18 Jan At risk -> 12 Jan recovery -> publish', async () => {
    const relay = demoService();
    const phoenix = manager('phoenix');

    const initial = await relay.workspaceView(phoenix, 'phoenix');
    expect(initial.perSprint[43].totals).toEqual({ cap: 360, used: 132 });
    expect(initial.schedule.forecasts.filter((entry) => entry.status === 'At risk')).toHaveLength(0);

    const breakdown = await relay.execute(phoenix, 'phoenix', { kind: 'generate-breakdown', requirementId: 'AHA-101' });
    expect(breakdown.label).toMatch(/8 draft stories · 160h/);

    const allocation = await relay.previewAllocation(phoenix, 'phoenix');
    expect(allocation.forecasts.find((entry) => entry.id === 'AHA-101')).toMatchObject({
      end: '2027-01-11',
      status: 'On track'
    });
    await relay.execute(phoenix, 'phoenix', {
      kind: 'apply-allocation',
      assignments: allocation.assignments.map((row) => ({
        storyId: row.storyId,
        assigneeId: row.assigneeId,
        sprintId: row.sprintId,
        manual: row.manual
      }))
    });

    const preview = await relay.previewScenario(phoenix, 'phoenix', {
      memberId: 'priya',
      start: '2026-12-10',
      end: '2026-12-16'
    });
    expect(preview.lostHours).toBe(30);
    expect(preview.restores).toBe(true);
    expect(preview.changes.map((entry) => entry.storyId)).toEqual(['MOB-201', 'MOB-203', 'MOB-208']);
    expect(preview.impact.find((entry) => entry.id === 'AHA-101')).toMatchObject({
      current: { end: '2027-01-11', status: 'On track' },
      withLeave: { end: '2027-01-18', status: 'At risk' },
      recovery: { end: '2027-01-12', status: 'On track' }
    });

    // Apply leave only -> Overview becomes At risk and capacity drops from 360h to 330h.
    const withLeave = await relay.execute(phoenix, 'phoenix', {
      kind: 'apply-scenario',
      memberId: 'priya',
      start: '2026-12-10',
      end: '2026-12-16',
      mode: 'leave'
    });
    expect(withLeave.view.perSprint[43].totals.cap).toBe(330);
    expect(withLeave.view.schedule.forecasts.find((entry) => entry.id === 'AHA-101')).toMatchObject({
      end: '2027-01-18',
      status: 'At risk'
    });

    // Re-plan draft work while keeping Priya's leave intact -> AHA-101 recovers to 12 Jan On track.
    const replan = await relay.previewAllocation(phoenix, 'phoenix');
    expect(replan.forecasts.find((entry) => entry.id === 'AHA-101')).toMatchObject({
      end: '2027-01-12',
      status: 'On track'
    });
    const recovered = await relay.execute(phoenix, 'phoenix', {
      kind: 'apply-allocation',
      assignments: replan.assignments.map((row) => ({
        storyId: row.storyId,
        assigneeId: row.assigneeId,
        sprintId: row.sprintId,
        manual: row.manual
      }))
    });
    expect(recovered.view.schedule.forecasts.filter((entry) => entry.status === 'At risk')).toHaveLength(0);

    const approved = await relay.execute(phoenix, 'phoenix', { kind: 'approve' });
    expect(approved.view.workspace.stage).toBe('Approved');
    const published = await relay.execute(phoenix, 'phoenix', { kind: 'publish' });
    expect(published.view.workspace.stage).toBe('Published');
  });

  it('reproduces Pillar 2: Program totals, Nova Sprint 44 gap, Orion direct match, Atlas 8-move consolidation and two-manager approvals', async () => {
    const relay = demoService();
    const portfolio = await relay.programPortfolio(program, 43);
    expect(portfolio.totals).toMatchObject({
      teams: 5,
      engineers: 29,
      capacity: 1716,
      scheduled: 1071,
      unreserved: 645,
      atRiskTeams: 0,
      atRiskRequirements: 0
    });

    const ex44 = await relay.exchangeView(program, 44);
    expect(ex44.teams.find((team) => team.id === 'nova')?.metrics).toMatchObject({ cap: 84, free: 0, gap: 84 });
    expect(ex44.teams.find((team) => team.id === 'orion')?.metrics).toMatchObject({ cap: 480, free: 192, idle: 4 });

    const nova = manager('nova');
    const orion = manager('orion');
    const vega = manager('vega');
    const atlas = manager('atlas');

    // Direct safe match: Orion -> Nova (0 draft moves).
    const req101Matches = await relay.exchangeMatches(nova, 'REQ-101');
    const orionDirect = req101Matches.find((match) => match.donorTeamId === 'orion' && !match.consolidate);
    expect(orionDirect).toMatchObject({ hours: 108, beforeGap: 102, afterGap: 0 });
    expect(orionDirect?.moved).toHaveLength(0);
    if (!orionDirect) throw new Error('Expected an Orion direct match for REQ-101.');

    await relay.executeExchange(nova, {
      kind: 'propose',
      requestId: 'REQ-101',
      donorTeamId: 'orion',
      personId: orionDirect.personId,
      consolidate: false
    });
    const proposal101 = (await relay.exchangeView(orion, 44)).proposals[0];
    await expect(
      relay.executeExchange(program, { kind: 'approve-donor', proposalId: proposal101.id })
    ).rejects.toBeInstanceOf(RelayAccessError);
    await relay.executeExchange(orion, { kind: 'approve-donor', proposalId: proposal101.id });
    await relay.executeExchange(nova, { kind: 'activate', proposalId: proposal101.id });

    // Workload consolidation match: Atlas -> Vega (8 safe draft moves, donor stays On track).
    const req103Matches = await relay.exchangeMatches(vega, 'REQ-103');
    const atlasConsolidated = req103Matches.find((match) => match.donorTeamId === 'atlas' && match.consolidate);
    expect(atlasConsolidated).toMatchObject({ hours: 108, beforeGap: 102, afterGap: 0 });
    expect(atlasConsolidated?.moved).toHaveLength(8);
    expect(atlasConsolidated?.donorForecasts.after.every((entry) => entry.status === 'On track')).toBe(true);
    if (!atlasConsolidated) throw new Error('Expected an Atlas consolidation match for REQ-103.');

    await relay.executeExchange(vega, {
      kind: 'propose',
      requestId: 'REQ-103',
      donorTeamId: 'atlas',
      personId: atlasConsolidated.personId,
      consolidate: true
    });
    const proposal103 = (await relay.exchangeView(atlas, 44)).proposals.find((entry) => entry.requestId === 'REQ-103');
    if (!proposal103) throw new Error('Expected proposal for REQ-103.');
    await relay.executeExchange(atlas, { kind: 'approve-donor', proposalId: proposal103.id });
    await relay.executeExchange(vega, { kind: 'activate', proposalId: proposal103.id });

    const finalExchange = await relay.exchangeView(program, 44);
    expect(finalExchange.loans.filter((loan) => loan.status === 'Active')).toHaveLength(2);
  });
});
