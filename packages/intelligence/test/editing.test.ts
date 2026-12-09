import { describe, expect, it } from 'vitest';
import { MockPlanningDatasetProvider } from '@planner/connectors';
import {
  createMemoryDataPlatform,
  ManagerEditService,
  ManagerLeaveDatasetProvider,
  ManagerPlanningDatasetProvider,
  ManagerRosterDatasetProvider
} from '@planner/data';
import { detectIntent, detectManagerEdit } from '../src/intent.js';
import { CapacityPlannerAgent } from '../src/service.js';
import type { Principal } from '../src/tools.js';

const reference = new Date('2026-11-20T00:00:00Z');
const lead: Principal = { userId: 'lead-1', roles: ['TEAM_LEAD'], teamIds: ['phoenix'] };

function setup(withEdits = true) {
  const platform = createMemoryDataPlatform();
  const datasets = new ManagerPlanningDatasetProvider(
    new ManagerLeaveDatasetProvider(
      new ManagerRosterDatasetProvider(new MockPlanningDatasetProvider(), platform.managerMembership),
      platform.managerLeaves
    ),
    platform.managerPlanning
  );
  const agent = new CapacityPlannerAgent(datasets, undefined, {
    models: null,
    managerEdits: withEdits ? new ManagerEditService(datasets, platform) : undefined
  });
  return { platform, agent };
}

describe('manager edit intent', () => {
  it('parses explicit roster, leave, planning, revert and undo commands', () => {
    expect(detectManagerEdit('Add Resource E to my team', reference)).toEqual({ action: 'INCLUDE_MEMBER', person: 'Resource E' });
    expect(detectManagerEdit('please remove Resource C from the team', reference)).toEqual({
      action: 'EXCLUDE_MEMBER',
      person: 'Resource C'
    });
    expect(detectManagerEdit('add a team member', reference)).toEqual({ action: 'INCLUDE_MEMBER' });
    expect(detectManagerEdit('Resource A is on leave from Dec 1 to Dec 3', reference)).toEqual({
      action: 'SAVE_LEAVE',
      person: 'Resource A',
      startDate: '2026-12-01',
      endDate: '2026-12-03',
      hoursPerDay: undefined
    });
    expect(detectManagerEdit('cancel Resource A’s leave', reference)).toMatchObject({ action: 'REVOKE_LEAVE', person: 'Resource A' });
    expect(detectManagerEdit('set hours per day to 7', reference)).toEqual({
      action: 'SAVE_PLANNING',
      values: { hoursPerWorkday: 7 }
    });
    expect(detectManagerEdit('set the planning window from Dec 1 to Dec 31', reference)).toEqual({
      action: 'SAVE_PLANNING',
      values: { planningStartDate: '2026-12-01', planningEndDate: '2026-12-31' }
    });
    expect(detectManagerEdit('set the target date to Dec 20', reference)).toEqual({
      action: 'SAVE_PLANNING',
      values: { targetDate: '2026-12-20' }
    });
    expect(detectManagerEdit('set the current sprint to Sprint 43', reference)).toEqual({
      action: 'SAVE_PLANNING',
      values: { currentSprintName: 'Sprint 43' }
    });
    expect(detectManagerEdit('edit planning settings', reference)).toEqual({ action: 'SAVE_PLANNING', values: {} });
    expect(detectManagerEdit('revert planning settings', reference)).toEqual({ action: 'REVERT_PLANNING' });
    expect(detectManagerEdit('undo', reference)).toEqual({ action: 'UNDO' });
  });

  it('never treats questions, what-ifs or status statements as edits', () => {
    expect(detectManagerEdit('who is on leave next week?', reference)).toBeUndefined();
    expect(detectManagerEdit('Is Resource A on leave on Dec 3?', reference)).toBeUndefined();
    expect(detectManagerEdit('TASK-3 is off track', reference)).toBeUndefined();
    expect(detectManagerEdit('show me my team', reference)).toBeUndefined();
    expect(detectIntent('What if Resource B is on leave from Dec 1 to Dec 5?', reference)).toMatchObject({ type: 'SCENARIO' });
  });
});

describe('manager edits from chat', () => {
  it('adds a member from another team, shows the effect and undoes it in the same conversation', async () => {
    const { agent } = setup();
    const added = await agent.respondDetailed('Add Resource E to my team');
    expect(added.text).toContain('Saved — Added Resource E (from atlas) to the Team Phoenix planning team.');
    expect(added.text).toContain('Jira and Workday are not changed');
    expect(added.edit?.undoToken).toBeDefined();
    expect(added.presentation?.kpis).toContainEqual(expect.objectContaining({ label: 'Team members', value: '4 → 5' }));

    const roster = await agent.respondDetailed('show me my team', { threadId: added.threadId });
    expect(roster.presentation?.tables?.[0]?.rows.map((row) => row[0]?.text)).toContain('Resource E');

    const undone = await agent.respondDetailed('undo', { threadId: added.threadId });
    expect(undone.text).toContain('Undone — Undid: Added Resource E');
    expect(undone.edit).toMatchObject({ undone: true });
    const after = await agent.respondDetailed('show me my team', { threadId: added.threadId });
    expect(after.presentation?.tables?.[0]?.rows.map((row) => row[0]?.text)).not.toContain('Resource E');
  });

  it('offers editable controls on the roster only to managers', async () => {
    const { agent } = setup();
    const manager = await agent.respondDetailed('show me my team');
    const table = manager.presentation?.tables?.[0];
    expect(table?.columns).toContain('Action');
    expect(table?.rows[0]?.at(-1)?.action?.request).toMatchObject({ kind: 'EXCLUDE_MEMBER' });
    expect(manager.presentation?.forms?.map((form) => form.kind)).toEqual(['INCLUDE_MEMBER', 'SAVE_LEAVE']);
    expect(manager.presentation?.forms?.[0]?.fields[0]?.choices?.map((choice) => choice.value)).toContain('resource-e');
    expect(manager.presentation?.charts?.[0]).toMatchObject({ kind: 'stacked', series: ['Assigned work', 'Unassigned capacity'] });

    const teamLead = await agent.respondDetailed('show me my team', { principal: lead });
    expect(teamLead.presentation?.tables?.[0]?.columns).not.toContain('Action');
    expect(teamLead.presentation?.forms).toBeUndefined();
    const refused = await agent.respondDetailed('Add Resource E to my team', { principal: lead });
    expect(refused.text).toContain('cannot change it');
    expect(refused.edit).toBeUndefined();
  });

  it('asks with a prefilled form when the request is incomplete and saves typed leave', async () => {
    const { agent, platform } = setup();
    const incomplete = await agent.respondDetailed('Resource B is on leave');
    expect(incomplete.text).toBe('Which dates is Resource B on leave?');
    expect(incomplete.presentation?.forms?.[0]).toMatchObject({ kind: 'SAVE_LEAVE', fields: expect.arrayContaining([expect.objectContaining({ name: 'employeeId', value: 'resource-b' })]) });

    const saved = await agent.respondDetailed('Resource B is on leave from Dec 1 to Dec 2');
    expect(saved.text).toContain('Recorded leave for Resource B: Dec 1 to Dec 2.');
    expect(await platform.managerLeaves.list('phoenix')).toHaveLength(1);
  });

  it('applies submitted form values and button undo through applyAction', async () => {
    const { agent, platform } = setup();
    const saved = await agent.applyAction({ kind: 'SAVE_PLANNING', hoursPerWorkday: 7 });
    expect(saved.edit?.undoToken).toBeDefined();
    expect(await platform.managerPlanning.get('phoenix')).toMatchObject({ hoursPerWorkday: 7 });

    const undone = await agent.applyAction({ kind: 'UNDO', token: saved.edit?.undoToken as string }, { threadId: saved.threadId });
    expect(undone.edit).toMatchObject({ undone: true });
    expect(await platform.managerPlanning.get('phoenix')).toBeUndefined();
  });

  it('explains when chat editing is not configured', async () => {
    const { agent } = setup(false);
    const reply = await agent.respondDetailed('Add Resource E to my team');
    expect(reply.text).toContain('Editing from chat is not enabled');
  });
});
