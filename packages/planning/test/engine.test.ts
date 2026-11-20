import { describe, expect, it } from 'vitest';
import { mockPlanningDatasets, mockPlanningDataset } from '@planner/fixtures';
import type { PlanningDataset } from '@planner/domain';
import { assessSkillFeasibility } from '../src/allocation.js';
import { calendarFor, nextWorkingDay, workingDaysBetween } from '../src/calendar.js';
import { calculateTeamCapacity, capacityEquation } from '../src/capacity.js';
import { validateDatasetReferences, validateDatasetSchema } from '../src/dataset-validation.js';
import { buildDeliveryPlan, riskIndex } from '../src/planner.js';
import { applyScenario, ScenarioError } from '../src/scenarios.js';
import { findSkillCandidates, resolveSkillMention } from '../src/skills.js';

const baseline = () => structuredClone(mockPlanningDataset);

describe('working calendar', () => {
  it('skips weekends and location-specific holidays', () => {
    const dataset = structuredClone(mockPlanningDatasets.enriched);
    const calendar = calendarFor(dataset);

    expect(workingDaysBetween('2026-11-20', '2026-12-17', calendarFor(baseline()))).toHaveLength(20);
    expect(workingDaysBetween('2026-12-14', '2026-12-14', calendar, 'India')).toEqual([]);
    expect(workingDaysBetween('2026-12-14', '2026-12-14', calendar, 'Poland')).toEqual(['2026-12-14']);
    expect(nextWorkingDay('2026-12-11', calendar, 'India')).toBe('2026-12-15');
  });
});

describe('capacity v2', () => {
  it('derives capacity from the calendar with reconcilable terms', () => {
    const team = calculateTeamCapacity(baseline());

    expect(team.totals).toMatchObject({
      grossHours: 640,
      leaveHours: 40,
      overheadHours: 75,
      otherAssignedHours: 40,
      availableForEpicHours: 485
    });
    expect(team.demandHours).toBe(301);
    expect(capacityEquation(team)).toBe(
      '640 h gross - 40 h leave - 75 h recurring overhead - 40 h other assigned work = 485 h available'
    );
  });

  it('applies FTE, holidays and leave per person', () => {
    const team = calculateTeamCapacity(structuredClone(mockPlanningDatasets.enriched));
    const parttime = team.people.find((person) => person.employeeId === 'resource-e');
    const platform = team.people.find((person) => person.employeeId === 'resource-f');

    expect(parttime).toMatchObject({ grossHours: 100, holidayHours: 4, netCapacityHours: 84 });
    expect(platform).toMatchObject({ leaveHours: 40, holidayHours: 8 });
  });

  it('uses reported aggregate figures when a source supplies them', () => {
    const dataset = baseline();
    dataset.employees = dataset.employees.map((employee) => ({
      ...employee,
      capacityHours: 160,
      unavailableHours: 10,
      committedHours: 20
    }));
    const team = calculateTeamCapacity(dataset);

    expect(team.people.every((person) => person.mode === 'AGGREGATE')).toBe(true);
    expect(team.totals.grossHours).toBe(640);
    expect(team.assumptions).toContain('Reported committed hours are assumed to exclude Jira-tracked work.');
  });
});

describe('skill-aware feasibility', () => {
  it('exposes a React Native shortfall that pooled capacity hides', () => {
    const dataset = baseline();
    const team = calculateTeamCapacity(dataset);
    const feasibility = assessSkillFeasibility(dataset, team);
    const reactNative = feasibility.groups.find((group) => group.key === 'React Native');

    expect(team.pooledGapHours).toBe(184);
    expect(feasibility.shortfallHours).toBe(12);
    expect(reactNative).toMatchObject({ demandHours: 112, allocatedHours: 100, shortfallHours: 12 });
    expect(feasibility.unusedCapacity.map((entry) => entry.employeeId)).toEqual([
      'resource-a',
      'resource-c',
      'resource-d'
    ]);
  });

  it('ranks qualified people above beginners and explains why', () => {
    const [first, second] = findSkillCandidates(baseline(), 'rn');

    expect(first).toMatchObject({
      employeeId: 'resource-b',
      qualifies: true,
      confidence: 'MEDIUM',
      availableHours: 100
    });
    expect(second).toMatchObject({ employeeId: 'resource-c', qualifies: false, confidence: 'LOW' });
    expect(second.reasons).toContain('below the intermediate level counted for delivery; suitable for pairing');
  });

  it('resolves aliases only to catalogued skills', () => {
    expect(resolveSkillMention(structuredClone(mockPlanningDatasets.enriched), 'anyone with k8s?')).toBe('Kubernetes');
    expect(resolveSkillMention(baseline(), 'anyone with k8s?')).toBeUndefined();
    expect(resolveSkillMention(baseline(), 'who knows Rust?')).toBeUndefined();
  });
});

describe('delivery schedule', () => {
  it('forecasts the earliest completion and its critical path', () => {
    const plan = buildDeliveryPlan(baseline());

    expect(plan.schedule?.completionDate).toBe('2026-12-21');
    expect(plan.schedule?.criticalPath).toEqual(['TASK-3', 'TASK-4']);
    const qa = plan.schedule?.items.find((item) => item.workItemId === 'PDS-117656');
    expect(qa).toMatchObject({ startDate: '2026-12-08', finishDate: '2026-12-15', waitingOn: ['dep-pofc-api'] });
  });

  it('does not invent a date when a dependency has no forecast', () => {
    const plan = buildDeliveryPlan(structuredClone(mockPlanningDatasets.degraded));

    expect(plan.schedule?.completionDate).toBeUndefined();
    expect(plan.risks.some((risk) => risk.code === 'DATA_QUALITY')).toBe(true);
  });
});

describe('recommendations', () => {
  it('closes the baseline gap with one evaluated action', () => {
    const plan = buildDeliveryPlan(baseline());
    const defer = plan.recommendations.find((entry) => entry.id === 'defer-TASK-3');

    expect(defer?.effect).toMatchObject({
      shortfallBeforeHours: 12,
      shortfallAfterHours: 0,
      completionBefore: '2026-12-21',
      completionAfter: '2026-12-17'
    });
    expect(defer?.tradeOff).toContain('Dec 4 target will be missed');
    expect(plan.recoveryPlan).toMatchObject({ recommendationIds: ['defer-TASK-3'], meetsTarget: true });
  });

  it('recommends escalating the late identity dependency in the enriched scenario', () => {
    const plan = buildDeliveryPlan(structuredClone(mockPlanningDatasets.enriched));

    expect(plan.schedule?.completionDate).toBe('2026-12-28');
    expect(plan.recoveryPlan).toMatchObject({ recommendationIds: ['escalate-dep-identity-sdk'], meetsTarget: true });
    expect(plan.recoveryPlan?.effect.completionAfter).toBe('2026-12-22');
  });

  it('reports no recovery that meets the target in the skill-crunch scenario', () => {
    const plan = buildDeliveryPlan(structuredClone(mockPlanningDatasets['not-feasible']));

    expect(plan.feasibility.shortfallHours).toBe(75);
    expect(plan.recoveryPlan?.meetsTarget).toBe(false);
  });

  it('keeps the risk index within 0-100 and penalizes severity', () => {
    expect(riskIndex([], 0)).toBe(100);
    expect(riskIndex([{ code: 'SKILL_GAP', severity: 'HIGH', message: 'x' }], 0)).toBe(90);
    expect(riskIndex([], 1000)).toBe(75);
  });
});

describe('scenario engine', () => {
  it('applies operations immutably and keeps the epic reconciled', () => {
    const dataset = baseline();
    const before = JSON.stringify(dataset);
    const next = applyScenario(dataset, [
      { kind: 'DEFER_WORK', workItemId: 'PDS-117650' },
      { kind: 'CHANGE_ESTIMATE', workItemId: 'TASK-4', remainingHours: 120 }
    ]);

    expect(JSON.stringify(dataset)).toBe(before);
    expect(next.workItems.find((item) => item.id === 'PDS-117632')?.remainingHours).toBe(301 - 16 + 8);
    expect(validateDatasetReferences(next)).toEqual([]);
  });

  it('adds temporary capacity that the allocation can use', () => {
    const next = applyScenario(baseline(), [
      {
        kind: 'ADD_TEMPORARY_CAPACITY',
        name: 'Contract RN engineer',
        skills: [{ name: 'React Native', level: 'INTERMEDIATE' }],
        startDate: '2026-11-23',
        endDate: '2026-11-24'
      }
    ]);

    expect(buildDeliveryPlan(next, undefined, { includeRecommendations: false }).feasibility.shortfallHours).toBe(0);
  });

  it('rejects invalid or unknown references', () => {
    expect(() => applyScenario(baseline(), [{ kind: 'DEFER_WORK', workItemId: 'NOPE-1' }])).toThrow(ScenarioError);
    expect(() =>
      applyScenario(baseline(), [{ kind: 'SHIFT_DEPENDENCY', dependencyId: 'dep-pofc-api', days: 1000 }])
    ).toThrow(ScenarioError);
  });
});

describe('fixture invariants', () => {
  it.each(Object.entries(mockPlanningDatasets))('%s is schema-valid, consistent and reconciled', (_name, dataset) => {
    const data: PlanningDataset = structuredClone(dataset);
    expect(validateDatasetSchema(data)).toEqual([]);
    expect(validateDatasetReferences(data)).toEqual([]);
    const epic = data.workItems.find((item) => item.id === 'PDS-117632');
    const childHours = data.workItems
      .filter((item) => item.parentWorkItemId === 'PDS-117632' && item.status !== 'DONE')
      .reduce((sum, item) => sum + item.remainingHours, 0);
    expect(epic?.remainingHours).toBe(childHours);
    expect(data.employees.every((employee) => employee.capacityHours === undefined)).toBe(true);
  });

  it('has at least six sprints of history', () => {
    expect(mockPlanningDataset.sprints?.length).toBeGreaterThanOrEqual(6);
    expect(mockPlanningDataset.history?.length).toBeGreaterThanOrEqual(6);
  });
});
