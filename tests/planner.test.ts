import { describe, expect, it } from 'vitest';
import { mockPlanningDataset } from '../src/data/mock-data.js';
import { calculateCapacity } from '../src/planning/capacity.js';
import { buildDeliveryPlan } from '../src/planning/planner.js';
import { findSkillCandidates } from '../src/planning/skills.js';

describe('AI Capacity & Delivery Planner MVP', () => {
  it('calculates available capacity', () => {
    const capacity = calculateCapacity(mockPlanningDataset);
    expect(capacity.totalCapacityHours).toBe(640);
    expect(capacity.availableHours).toBe(282);
    expect(capacity.requiredHours).toBe(285);
    expect(capacity.capacityGapHours).toBe(-3);
  });

  it('finds hidden React Native skill', () => {
    const candidates = findSkillCandidates(mockPlanningDataset, 'React Native');
    expect(candidates[0].employeeId).toBe('resource-b');
    expect(candidates[0].currentWorkItemId).toBe('TASK-3');
    expect(candidates[0].availableHours).toBe(64);
    expect(mockPlanningDataset.workItems.find((item) => item.id === 'TASK-4')?.assignedEmployeeId).toBeUndefined();
  });

  it('flags delivery risks and produces recommendations', () => {
    const plan = buildDeliveryPlan(mockPlanningDataset);
    expect(plan.risks.some((r) => r.code === 'DEPENDENCY_LATE')).toBe(true);
    expect(plan.recommendations.length).toBeGreaterThan(0);
  });
});
