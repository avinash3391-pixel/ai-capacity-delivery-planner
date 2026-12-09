import { describe, expect, it } from 'vitest';
import { CapacityPlannerAgent } from '../src/service.js';
import { detectIntent } from '../src/intent.js';
import { MockPlanningDatasetProvider } from '@planner/connectors';

describe('detectIntent', () => {
  it('recognizes an expertise question as a skill search', () => {
    expect(detectIntent('do we have react native expertise?')).toEqual({
      type: 'SKILL_SEARCH',
      skill: 'React Native'
    });
  });

  it('extracts a requested delivery date from the manager question', () => {
    expect(detectIntent('Can we deliver POFC Mobile by November 30, 2026?')).toEqual({
      type: 'DELIVERY_PLAN',
      requestedTargetDate: '2026-11-30'
    });
  });

  it('distinguishes a delivery forecast from a target-date assessment', () => {
    expect(detectIntent('when can we be able to deliver the POFC app?')).toEqual({
      type: 'DELIVERY_FORECAST'
    });
  });

  it('answers skill searches with assignment context and a mock-data caveat', async () => {
    const response = await new CapacityPlannerAgent().respond('do we have react native expertise?');

    expect(response).toContain('Resource B');
    expect(response).toContain('100 h unallocated in Nov 20-Dec 17');
    expect(response).toContain('currently assigned to TASK-3 (LOW priority)');
    expect(response).toContain('below the intermediate level counted for delivery');
    expect(response).toContain('Validate availability before assigning');
    expect(response).toContain('Illustrative mock data');
  });

  it('resolves skills catalogued by the selected dataset', async () => {
    const agent = new CapacityPlannerAgent(new MockPlanningDatasetProvider('enriched'));

    const response = await agent.respond('who has Kubernetes expertise?');
    expect(response).toContain('Kubernetes skill match');
    expect(response).toContain('Resource F');
  });

  it('does not reinterpret an unknown skill as a default demo skill', async () => {
    const response = await new CapacityPlannerAgent().respond('who has Rust expertise?');

    expect(response).toContain('could not identify a catalogued skill');
    expect(response).not.toContain('React Native skill match');
  });

  it('explains that recovery options need manager review', async () => {
    const response = await new CapacityPlannerAgent().respond('Recommend the best recovery plan');

    expect(response).toContain('alternatives for manager review');
    expect(response).toContain('not automatic or cumulative assignments');
    expect(response).toContain('Defer TASK-3 to free Resource B for React Native work');
    expect(response).toContain('Dec 21, 2026 (2026-12-21) -> Dec 17, 2026 (2026-12-17)');
    expect(response).toContain('Trade-off:');
    expect(response).toContain('Illustrative mock data');
  });

  it('labels the delivery decision, evidence, and sample data accurately', async () => {
    const response = await new CapacityPlannerAgent().respond('Can we deliver POFC Mobile by December 17, 2026?');

    expect(response).toContain('Decision: AT RISK');
    expect(response).toContain('Requested delivery date: Dec 17, 2026 (2026-12-17)');
    expect(response).toContain(
      '640 h gross - 40 h leave - 75 h recurring overhead - 40 h other assigned work = 485 h available'
    );
    expect(response).toContain('Epic remaining effort: 301 h');
    expect(response).toContain('React Native: 112 h needed; Resource B 100 h; 12 h short');
    expect(response).toContain('Earliest calculable completion: Dec 21, 2026 (2026-12-21)');
    expect(response).toContain('not a delivery probability');
    expect(response).toContain('Illustrative mock data');
  });

  it('assesses an earlier requested date with its own capacity period', async () => {
    const response = await new CapacityPlannerAgent().respond('Can we deliver POFC Mobile by November 30?');

    expect(response).toContain('Decision: NOT FEASIBLE');
    expect(response).toContain('Requested delivery date: Nov 30, 2026 (2026-11-30)');
    expect(response).toContain('Configured epic target: Dec 17, 2026 (2026-12-17)');
    expect(response).toContain('Assessment period: Nov 20, 2026 (2026-11-20) to Nov 30, 2026 (2026-11-30)');
  });

  it('forecasts the earliest delivery date from the schedule', async () => {
    const response = await new CapacityPlannerAgent().respond('when can we be able to deliver the POFC app?');

    expect(response).toContain('Earliest calculable completion: Dec 21, 2026 (2026-12-21)');
    expect(response).toContain('Driven by: TASK-3 -> TASK-4');
    expect(response).not.toContain('Decision: NOT ENOUGH CURRENT DATA');
  });

  it('does not invent a forecast when a dependency date is unknown', async () => {
    const agent = new CapacityPlannerAgent(new MockPlanningDatasetProvider('degraded'));
    const response = await agent.respond('when can we be able to deliver the POFC app?');

    expect(response).toContain('Decision: NOT ENOUGH CURRENT DATA');
    expect(response).toContain('Not determinable from the current planning data');
    expect(response).toContain('Ask the owning team for a forecast date');
  });

  it('recognizes a request to list team members', () => {
    expect(detectIntent('list out team member')).toEqual({ type: 'TEAM_ROSTER' });
  });

  it('recognizes a leave schedule question instead of defaulting to a delivery plan', () => {
    expect(detectIntent('who all are on leave in next 2 weeks?')).toEqual({ type: 'LEAVE_QUERY', weeks: 2 });
  });

  it('recognizes work assignment, bug, and carry-over questions', () => {
    expect(detectIntent('who is working on what?')).toEqual({ type: 'WORK_OVERVIEW', filter: 'ALL' });
    expect(detectIntent('show open bugs')).toEqual({ type: 'WORK_OVERVIEW', filter: 'BUGS' });
    expect(detectIntent('show me open Jira')).toEqual({ type: 'WORK_OVERVIEW', filter: 'OPEN' });
    expect(detectIntent('show pre-QA Jira')).toEqual({
      type: 'WORK_OVERVIEW',
      filter: 'OPEN',
      statusName: 'Pre-QA'
    });
    expect(detectIntent('show bugs under epic PDS-117632 for version 2026.12')).toEqual({
      type: 'WORK_OVERVIEW',
      filter: 'BUGS',
      epicId: 'PDS-117632',
      version: '2026.12'
    });
    expect(detectIntent('show bugs under a specific epic')).toMatchObject({ type: 'CLARIFY' });
    expect(detectIntent('show bugs for a specific version')).toMatchObject({ type: 'CLARIFY' });
    expect(detectIntent('what is carried over from last sprint?')).toEqual({
      type: 'WORK_OVERVIEW',
      filter: 'CARRY_OVER'
    });
  });

  it('recognizes requests for unassigned tasks', () => {
    expect(detectIntent('list task that are unassigned')).toEqual({ type: 'WORK_OVERVIEW', filter: 'UNASSIGNED' });
    expect(detectIntent('show tasks with no assignee')).toEqual({ type: 'WORK_OVERVIEW', filter: 'UNASSIGNED' });
  });

  it('lists only open unassigned task-level work', async () => {
    const agent = new CapacityPlannerAgent();
    const response = await agent.respond('list task that are unassigned');

    expect(response).toContain('Open unassigned tasks');
    expect(response).toContain('PDS-117650');
    expect(response).toContain('Unassigned');
    expect(response).not.toContain('**PDS-117632** (');
    expect(response).not.toContain('**TASK-2**');
  });

  it('treats bandwidth questions as current-sprint questions', () => {
    expect(detectIntent('what is our team bandwidth?')).toEqual({ type: 'SPRINT_BANDWIDTH' });
    expect(detectIntent('how much sprint capacity do we have?')).toEqual({ type: 'SPRINT_BANDWIDTH' });
    expect(detectIntent('how much capacity do we have this sprint?')).toEqual({ type: 'SPRINT_BANDWIDTH' });
  });

  it('answers bandwidth from current-sprint assignments, not annual capacity', async () => {
    const agent = new CapacityPlannerAgent();
    const response = await agent.respond('what is our team bandwidth?');

    expect(response).toContain('Current sprint bandwidth — Sprint 42');
    expect(response).toContain('Resource A');
    expect(response).toContain('TASK-2');
    expect(response).toContain('not annual capacity');
    expect(response).not.toContain('160 h');
  });

  it('returns presentation data for team, Jira and delivery progress questions', async () => {
    const agent = new CapacityPlannerAgent();

    const roster = await agent.respondDetailed('show me my team');
    expect(roster.text).toContain('Team Phoenix members');
    expect(roster.presentation?.tables?.[0]?.columns).toContain('Member');
    expect(roster.presentation?.tables?.[0]?.rows[0]?.[0]?.text).toContain('Resource A');

    const jira = await agent.respondDetailed('show me open Jira');
    expect(jira.text).toContain('Open Jira items');
    expect(jira.presentation?.tables?.[0]?.columns).toContain('Key');
    expect(jira.presentation?.tables?.[0]?.rows[0]?.[0]).toMatchObject({ jiraKey: expect.any(String) });

    const progress = await agent.respondDetailed('show delivery progress for December 17, 2026');
    expect(progress.text).toContain('Decision:');
    expect(progress.presentation?.kpis?.length).toBeGreaterThan(0);
    expect(progress.presentation?.tables?.[0]?.columns).toContain('Key');

    const skills = await agent.respondDetailed('do we have react native expertise?');
    expect(skills.presentation?.kpis?.length).toBeGreaterThan(1);
    expect(skills.presentation?.charts?.[0]).toMatchObject({ kind: 'bar', unit: 'h' });
    expect(skills.presentation?.tables?.[0]?.columns).toEqual(
      expect.arrayContaining(['Candidate', 'Proficiency', 'Evidence', 'Available'])
    );

    const capacity = await agent.respondDetailed('show team capacity');
    expect(capacity.presentation?.tables?.some((table) => table.title === 'Skill coverage')).toBe(true);
  });

  it('answers work questions with assigned Jira work and sprint context', async () => {
    const agent = new CapacityPlannerAgent();
    const response = await agent.respond('who is working on what?');

    expect(response).toContain('Resource A');
    expect(response).toContain('TASK-2');
    expect(response).toContain('Sprint 42');
    expect(response).toContain('not a live Jira feed');
  });

  it('answers scoped Jira requests by workflow, epic and version', async () => {
    const agent = new CapacityPlannerAgent();

    const preQa = await agent.respond('show me pre QA Jira');
    expect(preQa).toContain('Jira status: Pre-QA');
    expect(preQa).toContain('PDS-117645');
    expect(preQa).toContain('PDS-117650');
    expect(preQa).not.toContain('TASK-2');

    const scopedBugs = await agent.respond('show bugs under epic PDS-117632 for version 2026.12');
    expect(scopedBugs).toContain('Open bugs (epic PDS-117632, version 2026.12)');
    expect(scopedBugs).toContain('PDS-117645');
    expect(scopedBugs).not.toContain('PDS-117650');
    expect(scopedBugs).toContain('Jira status: Pre-QA');
  });

  it('filters the overview to bugs or sprint carry-over', async () => {
    const agent = new CapacityPlannerAgent();

    await expect(agent.respond('show bugs')).resolves.toContain('PDS-117645');
    await expect(agent.respond('show bugs')).resolves.not.toContain('TASK-2');
    await expect(agent.respond('show carry-over from last sprint')).resolves.toContain('TASK-3');
    await expect(agent.respond('show carry-over from last sprint')).resolves.not.toContain('PDS-117645');
  });

  it('lists sample leave entries for a date-range question', async () => {
    const agent = new CapacityPlannerAgent();

    const response = await agent.respond('who all are on leave in next 2 weeks?');
    expect(response).toContain('Sample leave schedule');
    expect(response).toContain('Resource A');
    expect(response).toContain('Resource C');
    expect(response).not.toContain('Resource D');
    expect(response).toContain('illustrative mock dates');
  });
});
